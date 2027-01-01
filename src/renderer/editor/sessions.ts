import { hashElementsVersion, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import { keepDeleted } from "../../shared/keepDeleted";
import { isSlim, updateMarks } from "../../shared/marks";
import { mergePages, withLost } from "../../shared/mergePages";
import { withoutOldShapes } from "../../shared/oldShapes";
import { inOrder } from "../../shared/orderKeys";
import { restoreVersion } from "../../shared/restoreVersion";
import { mergeHeads } from "../../shared/stamped";
import type { PageChange, PageFile, TreeNode } from "../../shared/types";
import { penUp } from "../penUp";
import type { Canvas } from "./canvas";
import { ImageStore } from "./images";
import { withFullEnds } from "./strokeEnds";
import { createSaver, type SaveState } from "./saver";

/*
 * A session is a page with everything about it that isn't on disk yet: a
 * whiteboard's only page, or one of a notebook's. It belongs to the page, not
 * to the editor: when someone opens another document, the old session goes on
 * until its last change is saved.
 */

/** Deleted shapes stay whole this long, for undoing and for others who change them at the same time. */
const WHOLE_MS = 90 * 24 * 60 * 60_000;

const isWhole = (element: ExcalidrawElement) => !isSlim(element);

/** Fills in what a file from another version or program leaves out. Without shapes that were deleted long ago: the canvas can't use them. */
export const read = (elements: readonly ExcalidrawElement[]) => withFullEnds(restoreElements(inOrder(elements).filter(isWhole), null));

/** A shape as it was in a file, the way it looks on the canvas. */
const asShown = (shape: ExcalidrawElement) => read([shape])[0] ?? shape;

/** Changes when any shape or the background changes. */
const fingerprint = (elements: readonly ExcalidrawElement[], background: string) => `${hashElementsVersion(elements)} ${elements.length} ${background}`;

/** True if two versions of a page would be the same file, apart from what reading it fills in. */
const isSamePage = (a: PageFile, b: PageFile) => {
  const gist = ({ elements, appState, marks, folio }: PageFile) =>
    JSON.stringify([elements.map(({ id, version, versionNonce, index }) => [id, version, versionNonce, index]), appState.viewBackgroundColor, marks, folio.edits]);
  return gist(a) === gist(b);
};

/** Programs that don't know FolioDraw's notes change the background without one. */
const withColorNoted = (page: PageFile, before: PageFile): PageFile => {
  const isUnnoted = page.appState.viewBackgroundColor !== before.appState.viewBackgroundColor && JSON.stringify(page.marks?.background) === JSON.stringify(before.marks?.background);
  return isUnnoted ? { ...page, marks: { ...page.marks, background: [(before.marks?.background?.[0] ?? 0) + 1, 0] } } : page;
};

const visibleIds = (elements: readonly ExcalidrawElement[]) => new Set(elements.flatMap((element) => (element.isDeleted ? [] : [element.id])));

/** True if a single change took away most of the drawing, such as opening a file over it. */
function isBigLoss(before: readonly ExcalidrawElement[], now: readonly ExcalidrawElement[]): boolean {
  const had = visibleIds(before);
  const has = visibleIds(now);
  let lost = 0;
  for (const id of had) if (!has.has(id)) lost++;
  return lost >= 20 || (lost >= 2 && lost * 2 >= had.size);
}

const { vault, device } = window.folio;
/** By page id. */
const sessions = new Map<string, Session>();
const listeners = new Set<() => void>();
let snapshot: readonly Session[] = [];
const announce = () => {
  snapshot = [...sessions.values()];
  for (const listener of listeners) listener();
};

/** For React: every session, again after each change of what they show. */
export const watchSessions = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const currentSessions = () => snapshot;
/** A page that is open, or whose last changes aren't saved yet. */
export const sessionOf = (pageId: string) => sessions.get(pageId);

export class Session {
  state: SaveState = "saved";
  readonly images = new ImageStore();
  /** The page with every change so far, saved or not. */
  page: PageFile;
  private canvas: Canvas | null = null;
  /** What the canvas last showed, to tell real changes from others. */
  private seen = "";
  /** The page when it was last noted what changed. */
  private noted: PageFile;
  /** The page as it's on disk, as far as we know. */
  private saved: PageFile;
  /** Earlier states that go into the history with the next save. */
  private readonly toKeep: PageFile[] = [];
  private closed = false;
  /** Pages that have to be saved before this one. */
  private readonly first = new Set<Session>();
  private readonly saver = createSaver({
    write: () => this.write(),
    onState: (state) => {
      this.state = state;
      if (state === "saved") this.finish();
      announce();
    },
  });

  constructor(
    readonly docId: string,
    public path: string,
    page: PageFile,
    private rev: string,
  ) {
    this.noted = this.saved = this.page = withoutOldShapes(page, Date.now() - WHOLE_MS);
  }

  get name(): string {
    return this.path.split("/").at(-1)!.replace(/\.folio$/, "");
  }

  get id(): string {
    return this.page.folio.id;
  }

  /** The shapes for a canvas that opens now. Deleted ones stay in `page`. */
  shapes() {
    const elements = read(this.everything().filter((element) => !element.isDeleted));
    this.seen = fingerprint(elements, this.page.appState.viewBackgroundColor);
    return elements;
  }

  /** Every shape, the deleted ones too. */
  everything() {
    return this.page.elements;
  }

  loadImages(have: BinaryFiles) {
    return this.images.load(this.path, this.page.elements, have);
  }

  attach(canvas: Canvas) {
    this.canvas = canvas;
    sessions.set(this.id, this); // it may just have finished saving and left
    announce();
  }

  /** The canvas closes. What isn't saved yet still will be. */
  detach(canvas: Canvas) {
    if (this.canvas === canvas) this.canvas = null;
    void this.flush().then(
      () => this.finish(),
      () => {},
    );
  }

  private finish() {
    if (!this.canvas && this.saver.idle && sessions.get(this.id) === this) {
      sessions.delete(this.id);
      announce();
    }
  }

  /** Notes for sync what changed since the last time. */
  private note() {
    this.noted = this.page = updateMarks(this.noted, this.page, device(), asShown);
  }

  /** The canvas changed, or only its selection or view did. */
  changed(elements: readonly ExcalidrawElement[], background: string, files: BinaryFiles) {
    this.images.collect(elements, files);
    const now = fingerprint(elements, background);
    if (now === this.seen) return;
    this.seen = now;
    if (isBigLoss(this.page.elements, elements)) this.toKeep.push(this.page);
    this.page = { ...this.page, elements: keepDeleted(this.page.elements, elements), appState: { viewBackgroundColor: background } };
    this.saver.changed(this.page);
  }

  /** The vault changed the page's details, such as its position. */
  headChanged({ head, rev, was }: PageChange) {
    this.page = { ...this.page, folio: mergeHeads(this.page.folio, head) };
    if (was === this.rev) this.rev = rev;
    // Another program had changed the page too, and only the vault has seen that.
    else void this.check().catch(() => {}); // the next save finds it as well
  }

  /** Saves now. Rejects if that doesn't work. */
  flush(): Promise<void> {
    return this.saver.flush();
  }

  /**
   * Saves the other page first the next time. When a shape moves to another
   * page, it's on both for a moment, and never on none.
   */
  saveAfter(other: Session) {
    if (!other.waitsFor(this)) this.first.add(other);
  }

  private waitsFor(other: Session): boolean {
    return other === this || [...this.first].some((session) => session.waitsFor(other));
  }

  /** Forgets everything about it, for a document that was deleted. */
  drop() {
    this.closed = true;
    this.saver.stop();
    sessions.delete(this.id);
    announce();
  }

  private async write() {
    try {
      await this.writeHere();
    } catch (error) {
      // Something else may have renamed or moved the document.
      const path = await vault.pathOf(this.docId);
      if (!path || path === this.path) throw error;
      this.path = path;
      await this.writeHere();
    }
  }

  private async writeHere() {
    for (const other of this.first) {
      await other.flush();
      this.first.delete(other);
    }
    if (this.toKeep.length) {
      const kept = this.toKeep.splice(0);
      for (const page of kept) await vault.keepVersion(page).catch(() => {}); // a safety net, not worth failing for
    }
    // Images first, so a page never refers to one that isn't there.
    await this.images.save(this.path);
    for (let tries = 0; tries < 5; tries++) {
      this.note();
      const page = this.page;
      const result = await vault.writePage(this.path, page, this.rev);
      if (this.closed) return;
      this.rev = result.rev;
      if (!("conflict" in result)) {
        this.saved = page;
        return;
      }
      await this.combine(result.conflict);
    }
    throw new Error("Another program keeps changing this file");
  }

  /** Looks whether another program changed the file, and combines its version with this one. */
  async check(): Promise<void> {
    const changed = await vault.readPageIfChanged(this.path, this.id, this.rev);
    if (changed && !this.closed) await this.takeOver(changed.page, changed.rev);
  }

  /** `page` was just read from disk. */
  async takeOver(page: PageFile, rev: string): Promise<void> {
    if (rev === this.rev) return;
    this.rev = rev;
    await this.combine(page);
    if (!isSamePage(this.page, page)) this.saver.changed(this.page);
  }

  /** Puts what another device or program wrote together with what's here. */
  private async combine(page: PageFile): Promise<void> {
    const files = this.canvas ? await this.images.load(this.path, page.elements, this.canvas.files()) : [];
    const remote = withColorNoted({ ...page, elements: [...read(page.elements), ...page.elements.filter(isSlim)] }, this.saved);
    if (this.canvas) await penUp();
    // Read the canvas only now: it may have changed while the images were loading.
    const { canvas } = this;
    if (canvas) this.page = { ...this.page, elements: keepDeleted(this.page.elements, canvas.elements()), appState: { viewBackgroundColor: canvas.background() } };
    this.note();
    const before = this.page;
    const { page: merged, lost, isReplaced } = mergePages(before, remote, this.saved);
    this.saved = remote;
    this.noted = this.page = merged;
    if (canvas) {
      // Something in use right now stays as it is, and counts as the newest change.
      const { editingTextElement, resizingElement, newElement } = canvas.state();
      const inUse = new Set([editingTextElement?.id, resizingElement?.id, newElement?.id]);
      const here = new Map(before.elements.filter(({ id }) => inUse.has(id)).map((element) => [element.id, element]));
      const both = here.size ? merged.elements.map((element) => here.get(element.id) ?? element) : merged.elements;
      const elements = canvas.adopt(both.filter(isWhole));
      const { viewBackgroundColor } = merged.appState;
      this.page = { ...merged, elements: keepDeleted(both, elements) };
      canvas.addFiles(files);
      this.seen = fingerprint(elements, viewBackgroundColor);
      canvas.show(elements, viewBackgroundColor, false);
    }
    if (isReplaced && !lost.length) await vault.keepVersion(before).catch(() => {});
    if (lost.length) await vault.keepVersion(withLost(merged, lost), true).catch(() => {}); // a safety net, not worth failing for
  }

  /** Brings an earlier version back. What's here now goes into the history first, so this can be undone there too. */
  async restore(version: PageFile): Promise<void> {
    const { canvas } = this;
    if (!canvas) return;
    await this.flush();
    await vault.keepVersion(this.page);
    canvas.addFiles(await this.images.load(this.path, version.elements, canvas.files()));
    const now = keepDeleted(this.page.elements, canvas.elements());
    const elements = canvas.adopt(restoreVersion(now, read(version.elements)).filter(isWhole));
    const { viewBackgroundColor } = version.appState;
    canvas.show(elements, viewBackgroundColor, true);
    this.changed(elements, viewBackgroundColor, canvas.files());
    await this.flush();
  }
}

/** Reads a page, or continues with it if its last changes aren't saved yet. */
export async function openPage(path: string, docId: string, pageId: string): Promise<{ session: Session; recovered: boolean }> {
  const { page, rev, recovered } = await vault.readPage(path, pageId);
  let session = sessions.get(pageId);
  if (session) {
    session.path = path;
    await session.takeOver(page, rev);
  } else {
    session = new Session(docId, path, page, rev);
    sessions.set(pageId, session);
    announce();
  }
  return { session, recovered };
}

const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const beforeSaving = new Set<() => void>();
/** For an editor that hands changes to its sessions with a delay: does that before everything is saved. */
export const onSaveAll = (handOver: () => void) => {
  beforeSaving.add(handOver);
  return () => void beforeSaving.delete(handOver);
};

/** Saves everything, or what's in this document or folder. Rejects if something can't be saved. */
export async function saveAll(within?: string): Promise<void> {
  for (const handOver of beforeSaving) handOver();
  const results = await Promise.allSettled([...sessions.values()].filter(({ path }) => within === undefined || isIn(path, within)).map((session) => session.flush()));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

/** FolioDraw renamed or moved something. */
export function relocateSessions(from: string, to: string) {
  for (const session of sessions.values()) if (isIn(session.path, from)) session.path = to + session.path.slice(from.length);
  announce();
}

/** For a document or folder that was deleted, or a vault that isn't used any more. */
export function dropSessions(within?: string) {
  for (const session of [...sessions.values()]) if (within === undefined || isIn(session.path, within)) session.drop();
}

/** The vault changed: follows documents that something else renamed or moved. */
export function followSessions(paths: ReadonlyMap<string, string>) {
  const current = new Set(paths.values());
  let moved = false;
  for (const session of sessions.values()) {
    const path = paths.get(session.docId);
    if (!path || path === session.path || current.has(session.path)) continue;
    session.path = path;
    moved = true;
  }
  if (moved) announce();
}

/** Documents by id, with where they are. */
export function pathsById(nodes: TreeNode[], paths = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    if (node.type === "folder") pathsById(node.children, paths);
    else if (node.id && !paths.has(node.id)) paths.set(node.id, node.path);
  }
  return paths;
}
