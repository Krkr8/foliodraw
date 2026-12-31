import { CaptureUpdateAction, getCommonBounds, hashElementsVersion } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { orderKeys } from "../../shared/orderKeys";
import { pagesOf, shift, slotAt, type Slot } from "../../shared/strip";
import { withIds } from "../../shared/withIds";
import type { Canvas } from "../editor/canvas";
import { isErasing } from "../pen/partialEraser";

/*
 * One Excalidraw canvas shows a notebook, but only the pages near the view are
 * on it: Excalidraw freezes with a whole notebook's strokes. This decides which
 * pages those are, and translates between the canvas and the pages' files.
 *
 * Excalidraw's undo knows nothing about pages. It can bring back a shape whose
 * page left the canvas, at the place it had then. So a page someone wrote on
 * stays until undo is cleared, and undo is cleared when pages move.
 */

/** What the store needs from a page's session; see `editor/sessions.ts`. */
export interface PageSession {
  /** The shapes to show, without deleted ones. */
  shapes(): readonly ExcalidrawElement[];
  /** Every shape in the page's file, the deleted ones too. */
  everything(): readonly ExcalidrawElement[];
  changed(elements: readonly ExcalidrawElement[], background: string, files: BinaryFiles): void;
  attach(canvas: Canvas): void;
  detach(canvas: Canvas): void;
  /** Saves the other page first the next time. */
  saveAfter(other: PageSession): void;
  loadImages(have: BinaryFiles): Promise<BinaryFileData[]>;
  flush(): Promise<void>;
}

export interface View {
  top: number;
  bottom: number;
}

export interface PageStore<S extends PageSession = PageSession> {
  /** The view moved: loads the pages there. */
  show(view: View): Promise<void>;
  /** The canvas changed, or only its selection or view did. False if `state` is no longer true. */
  changed(elements: readonly ExcalidrawElement[], state: AppState): boolean;
  /** Hands what changed on the canvas to the pages now. */
  sync(): void;
  /** Adds a drawing from elsewhere, with its middle at a place on the canvas. One step to undo. */
  add(elements: readonly ExcalidrawElement[], x: number, y: number): void;
  /** Pages were added, removed or moved. The page `keep` stays where it is in the window. */
  rearrange(slots: Slot[], keep?: string): Promise<void>;
  /** Reads pages again that couldn't be read. */
  retry(ids: readonly string[]): Promise<void>;
  /** What's on a page now. */
  shapesOn(pageId: string): ExcalidrawElement[];
  /** Saves everything. Rejects if that doesn't work. */
  flush(): Promise<void>;
  /** Call it before Excalidraw closes and throws its shapes away. */
  close(): void;
  readonly slots: readonly Slot[];
  /** In order. */
  loaded(): string[];
  session(pageId: string): S | undefined;
  /** Pages that can't be read. */
  readonly failed: ReadonlySet<string>;
  /** Pages in view were left out because they hold too much. */
  readonly tooMuch: boolean;
}

/** With 10,000 strokes on the canvas drawing is smooth, with 30,000 it stops. */
const MOST_SHAPES = 8000;
/** Pages out of reach leave earlier: Excalidraw keeps a bitmap of every stroke it has drawn. */
const KEPT_SHAPES = 4000;
const MOST_PAGES = 60;
/** After this many shapes left, Excalidraw is made to forget them; later if there's something to undo. */
const FORGET_AFTER = 10_000;
const FORGET_UNDO_AFTER = 40_000;
/** Loaded on each side of the view. */
const NEIGHBORS = 2;
const SYNC_MS = 200;
const PAGE_BACKGROUND = "#ffffff";

/** A shape on the canvas as it was when we last looked, and the same shape as its page has it. */
interface Placed {
  pageId: string;
  version: number;
  nonce: number;
  index: string | null;
  page: ExcalidrawElement;
}

type Capture = Parameters<ExcalidrawImperativeAPI["updateScene"]>[0]["captureUpdate"];

const isHeld = (state: AppState) => !!state.newElement || !!state.multiElement || state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating;
/** Something is being drawn, moved or erased right now. */
export const isBusy = (api: ExcalidrawImperativeAPI) => isHeld(api.getAppState()) || isErasing(api);
const asMap = (elements: readonly ExcalidrawElement[]) => new Map(elements.map((element) => [element.id, element]));

export function createPageStore<S extends PageSession>({
  api,
  slots: firstSlots,
  load,
  mayLoad = () => true,
  onLoaded = () => {},
}: {
  api: ExcalidrawImperativeAPI;
  slots: Slot[];
  load(pageId: string): Promise<S>;
  /** False for pages that should wait, for example while someone scrolls past them. */
  mayLoad?(pageId: string): boolean;
  /** Another page is on the canvas, or one couldn't be read. */
  onLoaded?(): void;
}): PageStore<S> {
  let slots = firstSlots;
  const pages = new Map<string, { session: S; canvas: Canvas }>();
  const failed = new Set<string>();
  const known = new Map<string, Placed>();
  /** How many shapes each page has, once it was loaded. */
  const sizes = new Map<string, number>();
  /** Pages undo could change. */
  const undoable = new Set<string>();
  /** Pages that aren't loaded but have a shape lying on them, which is with the nearest loaded page until then. */
  let awaited = new Set<string>();
  /** Shapes that were put on a page before it was loaded, and that page. They belong on top of what it brought. */
  const late = new Map<string, string>();
  /** How many shapes left the canvas, but not Excalidraw's memory. */
  let leftovers = 0;
  let tooMuch = false;
  let closed = false;

  const inUse = () => isBusy(api);
  /** Always the canvas itself: Excalidraw reports a change a moment after it happened. */
  const onCanvas = () => api.getSceneElementsIncludingDeleted();
  // What was there before a dropped drawing replaced it.
  let reported: readonly ExcalidrawElement[] = [];
  let scroll: Pick<AppState, "scrollX" | "scrollY" | "zoom"> = api.getAppState();
  /** The canvas when we last looked. */
  let seen = { hash: 0, count: 0 };
  /** Look at every shape again, even if none changed. */
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const slotOf = (pageId: string) => slots.find(({ id }) => id === pageId);
  const loadedSlots = () => slots.filter(({ id }) => pages.has(id));

  const put = (elements: readonly ExcalidrawElement[], captureUpdate: Capture = CaptureUpdateAction.NEVER, appState: Partial<AppState> = {}) => {
    api.updateScene({ elements, captureUpdate, appState: appState as AppState });
    reported = elements;
    seen = { hash: hashElementsVersion(elements), count: elements.length };
  };
  const remember = (canvas: ExcalidrawElement, pageId: string, page: ExcalidrawElement) =>
    known.set(canvas.id, { pageId, version: canvas.version, nonce: canvas.versionNonce, index: canvas.index, page });

  // --- From the canvas to the pages ---

  const liftLate = () => {
    if (!late.size || closed || inUse() || api.getAppState().editingTextElement) return;
    const elements = onCanvas();
    const under = pagesOf(elements, slots);
    // Some may have been taken back to where they were.
    const isLate = ({ id }: ExcalidrawElement) => late.has(id) && late.get(id) === under.get(id);
    const lifted = [...elements.filter((element) => !isLate(element)), ...elements.filter(isLate)];
    late.clear();
    const keys = orderKeys(lifted.map(({ index }) => index));
    put(lifted.map((element, i) => (element.index === keys[i] ? element : ({ ...element, index: keys[i] } as ExcalidrawElement))));
    dirty = true;
  };

  const sync = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pages.size) return;
    let elements = onCanvas();
    if (isReplaced(elements)) {
      if (!closed) undoReplacing(reported, elements);
      return;
    }
    liftLate();
    elements = onCanvas();
    const hash = hashElementsVersion(elements);
    if (!dirty && hash === seen.hash && elements.length === seen.count) return;
    seen = { hash, count: elements.length };

    const state = api.getAppState();
    const held = !closed && isHeld(state);
    dirty = held; // look again when it's let go
    const unfinished = closed ? undefined : (state.newElement?.id ?? state.multiElement?.id);

    const target = pagesOf(elements, loadedSlots());
    const slotsById = new Map(slots.map((slot) => [slot.id, slot]));
    const lists = new Map([...pages.keys()].map((id) => [id, [] as { canvas: ExcalidrawElement; page: ExcalidrawElement; index: string | null }[]]));
    const touched = new Set<string>();
    const moves: [from: string, to: string][] = [];
    const gone = new Set(known.keys());
    const inFiles = new Map<string, Map<string, ExcalidrawElement>>();
    const inFile = (pageId: string) => {
      let shapes = inFiles.get(pageId);
      if (!shapes) inFiles.set(pageId, (shapes = asMap(pages.get(pageId)!.session.everything())));
      return shapes;
    };

    if (!held) {
      const under = pagesOf(elements, slots);
      awaited = new Set(elements.flatMap(({ id, isDeleted }) => (isDeleted || pages.has(under.get(id)!) ? [] : [under.get(id)!])));
    }
    for (const element of elements) {
      gone.delete(element.id);
      const before = known.get(element.id);
      if (!before && (element.isDeleted || element.id === unfinished)) continue;
      const pageId = before && (element.isDeleted || held) ? before.pageId : target.get(element.id)!;
      const moved = !!before && before.pageId !== pageId;
      if (before && !moved && before.version === element.version && before.nonce === element.versionNonce && before.index === element.index) {
        lists.get(pageId)!.push({ canvas: element, page: before.page, index: before.page.index });
        continue;
      }
      touched.add(pageId);
      if (moved) {
        touched.add(before.pageId);
        moves.push([before.pageId, pageId]);
      }
      let page = shift([element], slotsById.get(pageId)!, "page")[0]!;
      // It has to win over what this page had, such as the mark that it was deleted here.
      const earlier = inFile(pageId).get(element.id);
      if (earlier && earlier.version >= page.version) page = { ...page, version: earlier.version + 1 };
      lists.get(pageId)!.push({ canvas: element, page, index: before && !moved && before.index === element.index ? before.page.index : null });
    }
    for (const id of gone) {
      touched.add(known.get(id)!.pageId);
      known.delete(id);
    }

    for (const pageId of touched) {
      undoable.add(pageId);
      const list = lists.get(pageId)!;
      const keys = orderKeys(list.map(({ index }) => index));
      const shapes = list.map(({ canvas, page }, i) => {
        const placed = page.index === keys[i] ? page : ({ ...page, index: keys[i] } as ExcalidrawElement);
        remember(canvas, pageId, placed);
        return placed;
      });
      sizes.set(pageId, shapes.length);
      pages.get(pageId)!.session.changed(shapes, PAGE_BACKGROUND, api.getFiles());
    }
    // Until the other page is saved, the shape stays in this one's file.
    for (const [from, to] of moves) pages.get(from)!.session.saveAfter(pages.get(to)!.session);
    if (awaited.size && !loading && nextToLoad()) work = loadAll();
  };

  /** Shapes never leave the canvas by themselves, deleted ones neither. If some are gone, something put another drawing in their place. */
  const isReplaced = (elements: readonly ExcalidrawElement[]) => {
    const there = new Set(elements.map(({ id }) => id));
    for (const id of known.keys()) if (!there.has(id)) return true;
    return false;
  };

  /** The canvas with a drawing added on top, its middle at x, y. Its shapes get new ids, so they can't clash with others. */
  const withAdded = (before: readonly ExcalidrawElement[], drawing: readonly ExcalidrawElement[], x: number, y: number) => {
    const added = drawing.filter(({ isDeleted }) => !isDeleted);
    if (!added.length) return before;
    const [left, top, right, bottom] = getCommonBounds(added);
    const placed = withIds(added, new Map(added.map(({ id }) => [id, crypto.randomUUID()]))).map((element) => ({
      ...element,
      x: element.x + x - (left + right) / 2,
      y: element.y + y - (top + bottom) / 2,
    }));
    const keys = orderKeys([...before.map(({ index }) => index), ...placed.map(() => null)]);
    return [...before, ...placed.map((element, i) => ({ ...element, index: keys[before.length + i] }) as ExcalidrawElement)];
  };

  /**
   * Excalidraw replaced the whole canvas with another drawing. `dropDrawing.ts`
   * keeps it from doing that; if it happens anyway, this puts everything back
   * and adds the drawing instead. Undo would only replace it again.
   */
  const undoReplacing = (before: readonly ExcalidrawElement[], now: readonly ExcalidrawElement[]) => {
    const had = asMap(before);
    const { width, height } = api.getAppState();
    const { scrollX, scrollY, zoom } = scroll;
    const added = now.filter((element) => had.get(element.id) !== element);
    const elements = withAdded(before, added, width / 2 / zoom.value - scrollX, height / 2 / zoom.value - scrollY);
    put(elements, CaptureUpdateAction.NEVER, { viewBackgroundColor: "transparent", scrollX, scrollY, zoom });
    clearUndo();
    dirty = true;
  };

  // --- From the pages to the canvas ---

  /**
   * Two pages can have a shape with the same id, when it was moved on one
   * device and changed on another. The canvas can't, so one gets a new id.
   */
  const separate = (pageId: string, elements: readonly ExcalidrawElement[]) => {
    const taken = elements.filter(({ id, isDeleted }) => !isDeleted && known.has(id) && known.get(id)!.pageId !== pageId);
    return taken.length ? withIds(elements, new Map(taken.map(({ id }) => [id, crypto.randomUUID()]))) : elements;
  };

  /** Shows what a page holds now. Shapes that didn't change stay the same objects: one of them may be in use. */
  const showPage = (pageId: string, elements: readonly ExcalidrawElement[], captureUpdate?: Capture) => {
    const slot = slotOf(pageId);
    if (!slot) return;
    const current = asMap(onCanvas());
    const entries: { canvas: ExcalidrawElement; page: ExcalidrawElement }[] = [];
    /** New shapes, by the id of the page's shape they come after. */
    const following = new Map<string | null, ExcalidrawElement[]>();
    const kept = new Set<string>();
    let previous: string | null = null;
    let lastIndex = "";
    for (const page of elements) {
      const before = known.get(page.id);
      if (before ? before.pageId !== pageId : page.isDeleted) continue;
      const there = current.get(page.id);
      if (there && before?.page.version === page.version && before.page.versionNonce === page.versionNonce && (there.index ?? "") > lastIndex) {
        kept.add(page.id);
        previous = page.id;
        lastIndex = there.index!;
        entries.push({ canvas: there, page });
        continue;
      }
      const canvas = { ...shift([page], slot, "strip")[0]!, index: null } as ExcalidrawElement;
      following.set(previous, [...(following.get(previous) ?? []), canvas]);
      entries.push({ canvas, page });
    }
    const next = onCanvas().flatMap((element) => {
      if (kept.has(element.id)) return [element, ...(following.get(element.id) ?? [])];
      return known.get(element.id)?.pageId === pageId ? [] : [element];
    });
    next.push(...(following.get(null) ?? []));
    // Excalidraw would give clashing order keys new values itself, and count that as a change.
    const keys = orderKeys(next.map(({ index }) => index));
    const ordered = next.map((element, i) => (element.index === keys[i] ? element : ({ ...element, index: keys[i] } as ExcalidrawElement)));
    const placed = asMap(ordered);
    for (const [id, before] of known) if (before.pageId === pageId) known.delete(id);
    for (const { canvas, page } of entries) remember(placed.get(canvas.id)!, pageId, page);
    sizes.set(pageId, entries.length);
    put(ordered, captureUpdate);
  };

  /** What a page's session sees of the canvas. */
  const canvasOf = (pageId: string): Canvas => ({
    elements() {
      sync();
      return onCanvas().flatMap(({ id }) => (known.get(id)?.pageId === pageId ? [known.get(id)!.page] : []));
    },
    background: () => PAGE_BACKGROUND,
    state: () => api.getAppState(),
    files: () => api.getFiles(),
    addFiles: (files) => api.addFiles(files),
    adopt: (elements) => separate(pageId, elements),
    show(elements, _background, canUndo) {
      if (closed || !pages.has(pageId)) return;
      if (canUndo) undoable.add(pageId);
      showPage(pageId, elements, canUndo ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER);
    },
  });

  const clearUndo = () => {
    api.history.clear();
    undoable.clear();
  };

  const unload = (ids: readonly string[]) => {
    if (!ids.length) return;
    sync();
    if (ids.some((id) => undoable.has(id))) clearUndo();
    put(
      onCanvas().filter(({ id }) => {
        const leaves = ids.includes(known.get(id)?.pageId ?? "");
        if (leaves) {
          known.delete(id);
          leftovers++;
        }
        return !leaves;
      }),
    );
    for (const id of ids) {
      const { session, canvas } = pages.get(id)!;
      pages.delete(id);
      session.detach(canvas);
    }
  };

  /**
   * Excalidraw's undo keeps a copy of every shape that ever was on the canvas,
   * which takes memory and makes each change slower. Only starting over
   * empties that. Everything is put back at once, so nobody sees it.
   */
  const forgetLeftovers = () => {
    if (leftovers < (undoable.size ? FORGET_UNDO_AFTER : FORGET_AFTER)) return;
    const state = api.getAppState();
    if (inUse() || state.editingTextElement || state.openDialog) return;
    sync();
    const elements = onCanvas();
    api.resetScene();
    undoable.clear();
    put(elements, CaptureUpdateAction.NEVER, state);
    leftovers = 0;
  };

  // --- Which pages ---

  let view: View | null = null;
  let loading = false;
  let work = Promise.resolve();

  /** The page in the middle of the view, those in it, and those to load, the nearest first. */
  const around = ({ top, bottom }: View) => {
    const places = new Map(slots.map(({ id }, i) => [id, i]));
    const placeAt = (y: number) => places.get(slotAt(slots, y).id)!;
    const [first, middle, last] = [placeAt(top), placeAt((top + bottom) / 2), placeAt(bottom)];
    const distance = (id: string) => Math.abs(places.get(id)! - middle);
    const ids = slots.map(({ id }) => id);
    return {
      middle: ids[middle]!,
      inView: new Set(ids.slice(first, last + 1)),
      wanted: ids.slice(Math.max(0, first - NEIGHBORS), last + NEIGHBORS + 1).sort((a, b) => distance(a) - distance(b)),
      distance,
    };
  };

  const selectedPages = () => new Set(Object.keys(api.getAppState().selectedElementIds).map((id) => known.get(id)?.pageId));

  const makeRoom = () => {
    if (!view) return;
    let shapes = known.size;
    let count = pages.size;
    if (shapes <= KEPT_SHAPES && count <= MOST_PAGES) return;
    const { middle, wanted, distance } = around(view);
    const selected = selectedPages();
    // First pages out of reach that undo doesn't need, then the others out of reach, then those in view. The farthest go first.
    const rank = (id: string) => (wanted.includes(id) ? 2 : undoable.has(id) || selected.has(id) ? 1 : 0);
    const leaving: string[] = [];
    for (const id of [...pages.keys()].filter((id) => id !== middle).sort((a, b) => rank(a) - rank(b) || distance(b) - distance(a))) {
      if (shapes <= (rank(id) ? MOST_SHAPES : KEPT_SHAPES) && count <= MOST_PAGES) break;
      leaving.push(id);
      shapes -= sizes.get(id)!;
      count--;
    }
    unload(leaving);
  };

  const nextToLoad = (): string | undefined => {
    tooMuch = false;
    if (!view || closed || !slots.length) return undefined;
    const { middle, inView, wanted } = around(view);
    let room = MOST_SHAPES;
    for (const id of wanted) if (pages.has(id)) room -= sizes.get(id)!;
    const canLoad = (id: string) => {
      if (pages.has(id) || failed.has(id) || !mayLoad(id)) return false;
      if (id === middle || (sizes.get(id) ?? 0) <= room) return true;
      tooMuch ||= inView.has(id);
      return false;
    };
    return wanted.find(canLoad) ?? [...awaited].find((id) => slotOf(id) && canLoad(id));
  };

  const loadPage = async (pageId: string) => {
    const session = await load(pageId).catch(() => null);
    if (!session) {
      failed.add(pageId);
      onLoaded();
      return;
    }
    const canvas = canvasOf(pageId);
    session.attach(canvas);
    if (closed || !slotOf(pageId)) {
      session.detach(canvas);
      return;
    }
    sync(); // what was drawn until now belongs to the pages that were there
    const own = session.shapes();
    const shapes = separate(pageId, own);
    pages.set(pageId, { session, canvas });
    showPage(pageId, shapes);
    if (shapes !== own) session.changed(shapes, PAGE_BACKGROUND, api.getFiles());
    dirty = true; // shapes that waited for this page can go there now
    for (const [id, under] of pagesOf(onCanvas(), slots)) if (under === pageId && known.get(id)?.pageId !== pageId) late.set(id, pageId);
    void session.loadImages(api.getFiles()).then((files) => void (files.length && !closed && api.addFiles(files)));
    makeRoom();
    onLoaded();
  };

  const loadAll = async () => {
    loading = true;
    try {
      for (let id = nextToLoad(); id; id = nextToLoad()) await loadPage(id);
    } finally {
      loading = false;
    }
    if (closed) return;
    sync();
    forgetLeftovers();
  };
  const show = (next: View) => {
    view = next;
    if (!loading) work = loadAll();
    return work;
  };

  return {
    show,
    changed(elements, state) {
      if (closed) return false;
      const before = reported;
      reported = elements;
      timer ??= setTimeout(sync, SYNC_MS);
      if (elements !== before && isReplaced(elements)) {
        undoReplacing(before, elements);
        return false;
      }
      const { scrollX, scrollY, zoom } = state;
      scroll = { scrollX, scrollY, zoom };
      return true;
    },
    sync,
    add(drawing, x, y) {
      sync();
      put(withAdded(onCanvas(), drawing, x, y), CaptureUpdateAction.IMMEDIATELY);
      dirty = true;
      sync();
    },
    async retry(ids) {
      if (ids.map((id) => failed.delete(id)).includes(true) && view) await show(view);
    },
    shapesOn(pageId) {
      sync();
      return onCanvas().filter(({ id, isDeleted }) => !isDeleted && known.get(id)?.pageId === pageId);
    },
    async rearrange(next, keep) {
      while (!closed && inUse()) await new Promise((done) => setTimeout(done, 50));
      if (closed) return;
      sync();
      // A shape over a page that isn't loaded would move along with the wrong one.
      for (let tries = 0; tries < 10 && awaited.size && (loading || nextToLoad()); tries++) {
        await (loading ? work : (work = loadAll()));
        while (!closed && inUse()) await new Promise((done) => setTimeout(done, 50));
        if (closed) return;
        sync();
      }
      failed.clear(); // perhaps they can be read now
      const before = new Map(slots.map((slot) => [slot.id, slot]));
      const after = new Map(next.map((slot) => [slot.id, slot]));
      unload([...pages.keys()].filter((id) => !after.has(id)));
      slots = next;
      const moved = new Set([...pages.keys()].filter((id) => before.get(id)!.x !== after.get(id)!.x || before.get(id)!.y !== after.get(id)!.y));
      const [was, is] = keep === undefined ? [] : [before.get(keep), after.get(keep)];
      const down = was && is ? is.y - was.y : 0;
      if (moved.size) clearUndo();
      if (moved.size || down) {
        const elements = onCanvas().map((element) => {
          const pageId = known.get(element.id)?.pageId;
          if (!pageId || !moved.has(pageId)) return element;
          const [from, to] = [before.get(pageId)!, after.get(pageId)!];
          return { ...element, x: element.x + to.x - from.x, y: element.y + to.y - from.y };
        });
        // Excalidraw's undo notices a new place only for shapes that are new to it. Otherwise it would later put them back to the old one.
        put(onCanvas().filter(({ id }) => !moved.has(known.get(id)?.pageId ?? "")));
        put(elements, undefined, { scrollY: api.getAppState().scrollY - down });
      }
      dirty = true;
      if (view) await show({ top: view.top + down, bottom: view.bottom + down });
    },
    async flush() {
      sync();
      await Promise.all([...pages.values()].map(({ session }) => session.flush()));
    },
    close() {
      if (closed) return;
      closed = true;
      dirty = true;
      sync();
      for (const { session, canvas } of pages.values()) session.detach(canvas);
      pages.clear();
    },
    get slots() {
      return slots;
    },
    loaded: () => loadedSlots().map(({ id }) => id),
    session: (pageId) => pages.get(pageId)?.session,
    failed,
    get tooMuch() {
      return tooMuch;
    },
  };
}
