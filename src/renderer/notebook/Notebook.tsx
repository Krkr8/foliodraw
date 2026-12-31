import { MainMenu } from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI, NormalizedZoomValue } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { byPosition } from "../../shared/positions";
import { layout, slotAt, type Slot } from "../../shared/strip";
import type { OpenDocument, PageChange, PageHead } from "../../shared/types";
import { Board } from "../editor/Board";
import { onSaveAll, openPage, sessionOf, type Session } from "../editor/sessions";
import { PaperIcon } from "../icons";
import { penUp } from "../penUp";
import { createPageImages, type PageImages } from "../pdf/pageImages";
import { readSizes } from "../pdf/importPdf";
import { UnusablePdf } from "../pdf/pdfFile";
import { createPdfPages } from "../pdf/pdfPages";
import { Menu, type MenuEntry } from "../sidebar/Menu";
import { keepInReach, placeOf, scrollTo, startAt, viewOf, wantedPages, type Look } from "./look";
import { DeletedPages } from "./DeletedPages";
import { attachDrop } from "./dropDrawing";
import { notebookSource } from "./exportNotebook";
import { NotebookDialog } from "./NotebookDialog";
import { finishFirst } from "../running";
import { PageBar } from "./PageBar";
import { afterDrawing, createPace } from "./pace";
import { createPagePictures, type PagePictures } from "./pagePictures";
import { createPageStore, isBusy, type PageStore } from "./pageStore";
import { Paper, type PaperHandle } from "./Paper";
import { lastPlace, rememberPlace } from "./places";

interface Props {
  /** Changes when the notebook is renamed or moved. */
  path: string;
  opened: OpenDocument;
  onNotice(notice: string): void;
}

const lookOf = ({ scrollX, scrollY, zoom, width, height }: AppState): Look => ({ scrollX, scrollY, zoom: zoom.value, width, height });
const sameLook = (a: Look, b: Look) => (Object.keys(a) as (keyof Look)[]).every((key) => a[key] === b[key]);

const TURN_MS = 180;
const UNDO_MS = 10_000;

/** A notebook: its pages below each other on one canvas. */
export function Notebook({ path, opened, onNotice }: Props) {
  const { vault } = window.folio;
  const docId = opened.document.id;
  // Everything here is read and changed by events, when a render's values are out of date.
  const now = useRef({ path, pages: opened.pages, document: opened.document, page: opened.pages[0]!.id, look: null as Look | null });
  now.current.path = path;
  const paper = useRef<PaperHandle>(null);
  const board = useRef<{ api: ExcalidrawImperativeAPI; store: PageStore<Session>; images: PageImages; written: PagePictures } | null>(null);
  const [start] = useState(() => ({ elements: [], appState: { viewBackgroundColor: "transparent" } }));

  /** What the controls show. */
  const [shown, setShown] = useState({ page: now.current.page, pages: opened.pages, document: opened.document });
  const updateControls = () => {
    const { page, pages, document } = now.current;
    setShown((shown) => (shown.page === page && shown.pages === pages && shown.document === document ? shown : { page, pages, document }));
  };
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [showPaper, setShowPaper] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  /** What just happened, and how to take it back. */
  const [done, setDone] = useState<{ label: string; text: string; undo(): void } | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [pdfs] = useState(() => createPdfPages(() => now.current.path));

  const numberOf = (pageId: string) => now.current.pages.findIndex(({ id }) => id === pageId) + 1;

  /** Pages someone was told about. */
  const told = useRef(new Set<string>());
  const load = async (pageId: string) => {
    const { session, recovered } = await openPage(now.current.path, docId, pageId);
    if (recovered) onNotice(`Page ${numberOf(pageId)} was damaged. You're seeing its last good version; the damaged file is still in the notebook's folder.`);
    return session;
  };

  const drawPaper = () => {
    const { look, pages, document } = now.current;
    if (!look || !board.current) return;
    const { store, images, written } = board.current;
    const { side, paper: usual } = document.notebook!;
    const own = new Map(pages.map(({ id, paper }) => [id, paper?.v]));
    const printed = new Set(pages.flatMap(({ id, pdf }) => (pdf ? [id] : [])));
    const loaded = new Set(store.loaded());
    paper.current?.draw(store.slots, look, {
      side: side.v,
      paperOf: (id) => own.get(id) ?? usual.v,
      picturesOf: (id) => (printed.has(id) ? images.picturesOf(id) : null),
      inkOf: (id) => (loaded.has(id) && !arriving.current.has(id) ? [] : written.picturesOf(id)),
      noteOn: (id) =>
        store.failed.has(id)
          ? "This page can't be read."
          : store.tooMuch && !loaded.has(id)
            ? "Zoom in to see this page."
            : images.failed.has(id)
              ? "This page of the PDF can't be shown."
              : null,
    });
  };
  /** Asks for the PDF pages in view, and the ones near them. */
  const wantPictures = () => {
    const { look, pages } = now.current;
    if (!look || !board.current) return;
    const { store, images } = board.current;
    const printed = new Set(pages.flatMap(({ id, pdf }) => (pdf ? [id] : [])));
    images.want(printed.size ? wantedPages(store.slots, look).filter(({ id }) => printed.has(id)) : [], look.zoom * devicePixelRatio);
  };

  // --- Scrolling fast ---

  /*
   * Excalidraw prepares every stroke when it first comes into view, and can't
   * keep up when someone races through full pages. Meanwhile, the pages show
   * pictures of what's written on them, and their real strokes come when the
   * scrolling ends.
   */
  const [pace] = useState(() => createPace(() => rest()));
  /** Pages whose real strokes were just put on the canvas, but may not be drawn yet. */
  const arriving = useRef(new Set<string>());
  const known = useRef(new Set<string>());

  const wantWritten = () => {
    const { look } = now.current;
    if (!look || !board.current) return;
    const { store, written } = board.current;
    const loaded = new Set(store.loaded());
    written.want(pace.isFast() ? wantedPages(store.slots, look, 4).filter(({ id }) => !loaded.has(id)) : [], look.zoom * devicePixelRatio);
  };
  /** Loads what's in view, then lets go of the pictures. */
  const rest = () => {
    const { look } = now.current;
    if (!look || !board.current) return;
    wantWritten();
    void board.current.store.show(viewOf(look)).then(() =>
      afterDrawing(() => {
        if (!board.current || pace.isFast()) return;
        board.current.written.forget();
        drawPaper();
      }),
    );
  };
  const noticeArrivals = () => {
    const { store, written } = board.current!;
    const loaded = store.loaded();
    const fresh = loaded.filter((id) => !known.current.has(id) && written.picturesOf(id).length);
    known.current = new Set(loaded);
    if (!fresh.length) return;
    for (const id of fresh) arriving.current.add(id);
    afterDrawing(() => {
      for (const id of fresh) arriving.current.delete(id);
      drawPaper();
    });
  };

  /** Follows the window: loads pages, remembers the place, and keeps the pages in reach. */
  const looked = (state: AppState) => {
    const { look: before } = now.current;
    const { api, store } = board.current!;
    const { slots } = store;
    const look = lookOf(state);
    if (before && sameLook(before, look)) return;
    // The pages stay in the middle when the window or the sidebar changes its width.
    const wider = before ? (look.width - before.width) / 2 / look.zoom : 0;
    const reach = keepInReach(slots, { ...look, scrollX: look.scrollX + wider });
    now.current.look = { ...look, ...reach };
    if (reach.scrollX !== look.scrollX || reach.scrollY !== look.scrollY) api.updateScene({ appState: reach });
    const view = viewOf(now.current.look);
    now.current.page = slotAt(slots, (view.top + view.bottom) / 2).id;
    rememberPlace(docId, placeOf(slots, now.current.page, now.current.look));
    if (before && before.scrollY !== look.scrollY) pace.moved(view.top);
    if (pace.isFast()) wantWritten();
    wantPictures();
    drawPaper();
    updateControls();
    void store.show(view);
  };

  const arrange = async (pages: PageHead[]) => {
    now.current.pages = pages;
    await board.current?.store.rearrange(layout(pages), now.current.page);
    now.current.look = null;
    if (board.current) looked(board.current.api.getAppState());
  };

  const look = async () => {
    const { pages: readable, unreadable, document } = await vault.open(now.current.path);
    // A page that can't be read for a moment keeps its place.
    const pages = [...readable, ...now.current.pages.filter(({ id }) => unreadable.includes(id))].sort(byPosition);
    if (JSON.stringify(document) !== JSON.stringify(now.current.document)) {
      now.current.document = document;
      drawPaper();
      updateControls();
    }
    if (pages.length && JSON.stringify(pages) !== JSON.stringify(now.current.pages)) {
      await penUp();
      await arrange(pages);
    }
  };

  const looking = useRef(Promise.resolve());
  /** Something else may have added, moved or deleted pages. One look at a time, so an older one never comes last. */
  const refresh = () => (looking.current = looking.current.catch(() => {}).then(look));

  // --- Turning and changing pages ---

  const turning = useRef(0);
  /** Scrolls to a page, quickly enough to be no delay and slowly enough to see where it went. */
  const goTo = (pageId: string) => {
    if (!board.current) return;
    const { api, store } = board.current;
    const slot = store.slots.find(({ id }) => id === pageId);
    if (!slot) return;
    cancelAnimationFrame(turning.current);
    const { scrollY: from } = api.getAppState();
    const to = scrollTo(slot, lookOf(api.getAppState()));
    const isFar = Math.abs(to - from) > 2 * slot.height;
    const start = performance.now();
    const step = (time: number) => {
      const part = isFar || matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : Math.min(1, Math.max(0, (time - start) / TURN_MS));
      api.updateScene({ appState: { scrollY: to + (from - to) * (1 - part) ** 3 } });
      if (part < 1) turning.current = requestAnimationFrame(step);
    };
    step(start);
  };

  const busy = useRef(false);
  /** Changes pages in the vault, then shows the result. One at a time: a second tap on the same button isn't a second page. */
  const change = async (action: () => Promise<PageChange[]>, { wait = false } = {}) => {
    while (wait && busy.current) await new Promise((done) => setTimeout(done, 20));
    if (busy.current || !board.current) return [];
    busy.current = true;
    try {
      const { store } = board.current;
      const changes = await action();
      for (const each of changes) store.session(each.head.id)?.headChanged(each);
      await refresh();
      return changes;
    } catch {
      setShowPaper(false); // it shows what was chosen, not what was saved
      onNotice("That couldn't be saved. Is the notebook still in its folder, and may FolioDraw write there?");
      return [];
    } finally {
      busy.current = false;
    }
  };
  const add = async (after: string | null) => {
    // Pages of a PDF have all kinds of sizes, and one between them should fit in.
    const { document, pages, page } = now.current;
    const beside = pages.find(({ id }) => id === page);
    const size = document.kind === "pdf" || beside?.pdf ? beside?.size?.v : undefined;
    const [added] = await change(() => vault.addPage(now.current.path, after, size && { size }));
    if (added) goTo(added.head.id);
  };
  const insert = async (file: File) => {
    try {
      const sizes = await readSizes(file);
      const changes = await change(() => vault.insertPdf(now.current.path, now.current.page, file, sizes));
      const ids = changes.slice(0, sizes.length).map(({ head }) => head.id);
      if (!ids.length) return;
      goTo(ids[0]!);
      const undo = () => {
        setDone(null);
        void change(async () => {
          const changes: PageChange[] = [];
          await board.current?.store.flush();
          for (const id of ids) changes.push(await vault.changePage(now.current.path, id, { deleted: true }));
          return changes;
        });
      };
      setDone({ label: "Added", text: ids.length === 1 ? "One page was added." : `${ids.length} pages were added.`, undo });
    } catch (error) {
      onNotice(`${file.name}: ${(error as Error).message}`);
    }
  };
  const move = async (pageId: string, after: string | null) => {
    await change(() => vault.movePage(now.current.path, pageId, after));
    goTo(pageId);
  };
  const remove = async (pageId: string) => {
    const number = numberOf(pageId);
    const [gone] = await change(async () => {
      // What was just written on it has to be there first, or it would look like someone wrote it later, and the page would stay.
      await board.current?.store.flush();
      return [await vault.changePage(now.current.path, pageId, { deleted: true })];
    });
    if (gone) setDone({ label: "Deleted", text: `Page ${number} was deleted.`, undo: () => void bringBack(pageId) });
  };
  const bringBack = async (pageId: string) => {
    setDone(null);
    await change(async () => [await vault.changePage(now.current.path, pageId, { deleted: false })]);
    goTo(pageId);
  };
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [done]);

  const turn = (by: 1 | -1, mayAdd = true) => {
    const { pages, page } = now.current;
    const next = pages[numberOf(page) - 1 + by];
    if (next) goTo(next.id);
    else if (by === 1 && mayAdd) void add(page);
  };

  /** Excalidraw would select everything on the canvas, also on the pages above and below that nobody sees. */
  const selectPage = () => {
    const { api, store } = board.current!;
    const shapes = store.shapesOn(now.current.page).filter((element) => !element.locked && !(element.type === "text" && element.containerId));
    const all = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, true as const]));
    api.updateScene({
      appState: {
        selectedElementIds: all(shapes.map(({ id }) => id)),
        selectedGroupIds: all(shapes.flatMap(({ groupIds }) => groupIds.slice(-1))),
        editingGroupId: null,
        selectedLinearElement: null,
        contextMenu: null,
      },
    });
  };
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!board.current || !(event.target as Element).closest?.(".context-menu [data-testid=selectAll]")) return;
      event.stopPropagation();
      selectPage();
    };
    addEventListener("click", onClick, true);
    return () => removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey || !board.current) return;
      const target = event.target as HTMLElement;
      if (document.querySelector("dialog[open]") || target.closest("input:not([type=radio], [type=checkbox]), textarea, select, [contenteditable=true], nav, [role=menu]")) return;
      const state = board.current.api.getAppState();
      if (state.editingTextElement || state.openMenu || state.openPopup || state.openDialog || state.multiElement || state.newElement) return;
      if (event.ctrlKey || event.metaKey) {
        const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.slice(-1).toLowerCase(); // Arabic keyboards have other letters
        if (letter === "a") selectPage();
        else if (letter !== "f") return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const { side } = now.current.document.notebook!;
      const [back, on] = side.v === "left" ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
      const canUseArrows = !Object.values(state.selectedElementIds).some(Boolean) && !target.closest("input, [role=radio]");
      if (event.key === "PageDown" || (canUseArrows && event.key === on)) turn(1, !event.repeat && now.current.document.kind !== "pdf"); // reading to the end shouldn't add pages
      else if (event.key === "PageUp" || (canUseArrows && event.key === back)) turn(-1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    addEventListener("keydown", onKeyDown, true);
    return () => removeEventListener("keydown", onKeyDown, true);
  }, []);

  const entries = (): MenuEntry[] => {
    const { page, pages } = now.current;
    const at = pages.findIndex(({ id }) => id === page);
    const idAt = (index: number) => pages[index]?.id ?? null;
    return [
      { label: "Add page before", action: () => void add(idAt(at - 1)) },
      { label: "Add page after", action: () => void add(page) },
      { label: "Insert PDF…", action: () => chooser.current!.click() },
      ...(at > 0 ? [{ label: "Move up", action: () => void move(page, idAt(at - 2)) }] : []),
      ...(at < pages.length - 1 ? [{ label: "Move down", action: () => void move(page, idAt(at + 1)) }] : []),
      { label: "Paper and margin…", action: () => setShowPaper(true) },
      { label: "Deleted pages…", action: () => setShowDeleted(true) },
      ...(pages.length > 1 ? [{ label: "Delete page", danger: true, action: () => void remove(page) }] : []),
    ];
  };

  const onReady = (api: ExcalidrawImperativeAPI) => {
    const written = createPagePictures({
      // What isn't saved yet is only in the page's session.
      read: async (id) => (sessionOf(id) ? JSON.stringify(sessionOf(id)!.page) : vault.pageText(now.current.path, id)),
      onReady() {
        drawPaper();
        // It may be a light page, which needn't wait.
        if (now.current.look && pace.isFast()) void store.show(viewOf(now.current.look));
      },
    });
    const store = createPageStore<Session>({
      api,
      slots: layout(now.current.pages),
      load,
      mayLoad: (id) => !pace.isFast() || written.isLight(id),
      onLoaded() {
        noticeArrivals();
        drawPaper();
        for (const id of store.failed) {
          if (!told.current.has(id)) onNotice(`Page ${numberOf(id)} can't be read. Its file is still in the notebook's folder.`);
          told.current.add(id);
        }
      },
    });
    const images = createPageImages({
      async draw(id, region, signal) {
        const place = now.current.pages.find((page) => page.id === id)?.pdf;
        if (!place) throw new Error("Not a PDF page");
        const drawn = await pdfs.draw(place, region, signal);
        told.current.delete("pdf");
        told.current.delete(`pdf ${id}`);
        return drawn;
      },
      onReady: drawPaper,
      onFailed(id, error) {
        // It's tried again whenever the window comes back.
        const what = error instanceof UnusablePdf ? "pdf" : `pdf ${id}`;
        if (told.current.has(what)) return;
        told.current.add(what);
        if (what === "pdf") onNotice("The PDF can't be read, so its pages are empty here. Is it still in the document's assets folder? What you write is saved.");
        else onNotice(`Page ${numberOf(id)} can't be shown as it is in the PDF. You can still write on it.`);
      },
      mayDraw: () => !isBusy(api),
    });
    board.current = { api, store, images, written };
    if (window.folio.isTest) (window as unknown as { __slots: () => readonly Slot[] }).__slots = () => store.slots;
    const { zoom, ...scroll } = startAt(store.slots, lastPlace(docId), api.getAppState());
    api.updateScene({ appState: { ...scroll, zoom: { value: zoom as NormalizedZoomValue } } });

    const quietly = (action: Promise<unknown>) => void action.catch(() => {}); // the next change or save tries again
    const save = () => quietly(store.flush());
    const check = (paths?: string[]) => {
      const isChanged = (id: string) => !paths || paths.includes(`${now.current.path}/pages/${id}.json`);
      quietly(refresh().then(() => store.retry([...store.failed].filter(isChanged))));
      for (const id of store.loaded()) if (isChanged(id)) quietly(store.session(id)!.check());
      images.retry();
    };
    const onFocus = () => check();
    const forget = vault.onChange((paths) => paths.some((changed) => changed.startsWith(`${now.current.path}/`)) && check(paths));
    const stop = onSaveAll(store.sync);
    const stopDrops = attachDrop((elements, files, { clientX, clientY }) => {
      const { offsetLeft, offsetTop, scrollX, scrollY, zoom } = api.getAppState();
      api.addFiles(Object.values(files));
      store.add(elements, (clientX - offsetLeft) / zoom.value - scrollX, (clientY - offsetTop) / zoom.value - scrollY);
    });
    // Excalidraw hears about it first, so a stroke has ended by then.
    const onUp = () => setTimeout(images.wake);
    // The page has to be there when someone starts to write.
    addEventListener("pointerdown", pace.stop, true);
    addEventListener("pointerup", onUp);
    addEventListener("blur", save);
    addEventListener("focus", onFocus);
    return () => {
      removeEventListener("pointerdown", pace.stop, true);
      removeEventListener("pointerup", onUp);
      removeEventListener("blur", save);
      removeEventListener("focus", onFocus);
      forget();
      stop();
      stopDrops();
      cancelAnimationFrame(turning.current);
      store.close();
      images.close();
      written.close();
      pdfs.close();
      board.current = null;
    };
  };

  return (
    <Board
      start={start}
      hasBackground={false}
      behind={<Paper ref={paper} />}
      menu={
        <MainMenu.Item icon={<PaperIcon />} onSelect={() => setShowPaper(true)}>
          Paper and margin…
        </MainMenu.Item>
      }
      exportSource={() => {
        board.current!.store.sync();
        return notebookSource({ ...now.current, pdfs });
      }}
      page={() => board.current?.store.session(now.current.page)}
      noteArea={() => board.current?.store.slots.find(({ id }) => id === now.current.page) ?? null}
      onReady={onReady}
      onChange={(elements, state) => {
        if (board.current?.store.changed(elements, state)) looked(state);
      }}
    >
      <PageBar
        number={shown.pages.findIndex(({ id }) => id === shown.page) + 1}
        count={shown.pages.length}
        side={shown.document.notebook!.side.v}
        onTurn={turn}
        onGo={(number) => goTo(now.current.pages[number - 1]!.id)}
        onMenu={setMenuAt}
      />
      {menuAt && <Menu at={menuAt} above entries={entries()} onClose={() => setMenuAt(null)} />}
      {showPaper && (
        <NotebookDialog
          isPdf={shown.document.kind === "pdf"}
          settings={shown.document.notebook!}
          page={shown.pages.find(({ id }) => id === shown.page)!}
          number={shown.pages.findIndex(({ id }) => id === shown.page) + 1}
          onNotebook={(changes) => void change(async () => (await vault.changeNotebook(now.current.path, changes), []), { wait: true })}
          onPage={(changes) => void change(async () => [await vault.changePage(now.current.path, now.current.page, changes)], { wait: true })}
          onClose={() => setShowPaper(false)}
        />
      )}
      {showDeleted && (
        <DeletedPages
          path={now.current.path}
          document={shown.document}
          pdfs={pdfs}
          onBringBack={(pageId) => {
            setShowDeleted(false);
            void bringBack(pageId);
          }}
          onClose={() => setShowDeleted(false)}
        />
      )}
      <input
        ref={chooser}
        type="file"
        accept=".pdf,application/pdf"
        hidden
        onChange={(event) => {
          const file = event.target.files![0];
          event.target.value = "";
          if (file) void finishFirst(insert(file));
        }}
      />
      {done && (
        <div className="recovered deleted" role="status" aria-label={done.label}>
          <p>{done.text}</p>
          <button onClick={done.undo}>Undo</button>
        </div>
      )}
    </Board>
  );
}
