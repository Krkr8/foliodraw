import { CaptureUpdateAction, hashElementsVersion, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { keepDeleted } from "../../shared/keepDeleted";
import { restoreVersion } from "../../shared/restoreVersion";
import { mergeHeads } from "../../shared/stamped";
import type { PageFile, TreeNode } from "../../shared/types";
import { ImageStore } from "./images";
import { createSaver, type SaveState } from "./saver";

/*
 * A session is a document with everything about it that isn't on disk yet. It
 * belongs to the document, not to the editor: when someone opens another
 * document, the old session goes on until its last change is saved.
 */

type Remote = Parameters<typeof reconcileElements>[1];

/** Changes when any shape or the background changes. */
const fingerprint = (elements: readonly ExcalidrawElement[], background: string) => `${hashElementsVersion(elements)} ${elements.length} ${background}`;

const visibleIds = (elements: readonly ExcalidrawElement[]) => new Set(elements.flatMap((element) => (element.isDeleted ? [] : [element.id])));

/** True if a single change took away most of the drawing, such as opening a file over it. */
function isBigLoss(before: readonly ExcalidrawElement[], now: readonly ExcalidrawElement[]): boolean {
  const had = visibleIds(before);
  const has = visibleIds(now);
  let lost = 0;
  for (const id of had) if (!has.has(id)) lost++;
  return lost >= 20 || (lost >= 2 && lost * 2 >= had.size);
}

const { vault } = window.folio;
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

export class Session {
  state: SaveState = "saved";
  readonly images = new ImageStore();
  /** The page with every change so far, saved or not. */
  page: PageFile;
  private canvas: ExcalidrawImperativeAPI | null = null;
  /** What the canvas last showed, to tell real changes from others. */
  private seen = "";
  /** The background on disk, to notice when another program changed it. */
  private savedBackground: string;
  /** Earlier states that go into the history with the next save. */
  private readonly toKeep: PageFile[] = [];
  private closed = false;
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
    this.page = page;
    this.savedBackground = page.appState.viewBackgroundColor;
  }

  get name(): string {
    return this.path.split("/").at(-1)!.replace(/\.folio$/, "");
  }

  /** The shapes for a canvas that opens now. */
  shapes() {
    const elements = restoreElements(this.page.elements, null);
    this.seen = fingerprint(elements, this.page.appState.viewBackgroundColor);
    return elements;
  }

  attach(canvas: ExcalidrawImperativeAPI) {
    this.canvas = canvas;
    sessions.set(this.docId, this); // it may just have finished saving and left
    announce();
  }

  /** The canvas closes. What isn't saved yet still will be. */
  detach(canvas: ExcalidrawImperativeAPI) {
    if (this.canvas === canvas) this.canvas = null;
    void this.flush().then(
      () => this.finish(),
      () => {},
    );
  }

  private finish() {
    if (!this.canvas && this.saver.idle && sessions.get(this.docId) === this) {
      sessions.delete(this.docId);
      announce();
    }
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

  /** Saves now. Rejects if that doesn't work. */
  flush(): Promise<void> {
    return this.saver.flush();
  }

  /** Forgets everything about it, for a document that was deleted. */
  drop() {
    this.closed = true;
    this.saver.stop();
    sessions.delete(this.docId);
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
    if (this.toKeep.length) {
      const kept = this.toKeep.splice(0);
      for (const page of kept) await vault.keepVersion(page).catch(() => {}); // a safety net, not worth failing for
    }
    // Images first, so a page never refers to one that isn't there.
    await this.images.save(this.path);
    for (let tries = 0; tries < 5; tries++) {
      const page = this.page;
      const result = await vault.writePage(this.path, page, this.rev);
      if (this.closed) return;
      this.rev = result.rev;
      if (!("conflict" in result)) {
        this.savedBackground = page.appState.viewBackgroundColor;
        return;
      }
      await this.combine(result.conflict);
    }
    throw new Error("Another program keeps changing this file");
  }

  /** Looks whether another program changed the file, and combines its version with this one. */
  async check(): Promise<void> {
    const changed = await vault.readPageIfChanged(this.path, this.page.folio.id, this.rev);
    if (changed && !this.closed) await this.takeOver(changed.page, changed.rev);
  }

  /** `page` was just read from disk. */
  async takeOver(page: PageFile, rev: string): Promise<void> {
    if (rev === this.rev) return;
    this.rev = rev;
    await this.combine(page);
    if (fingerprint(this.page.elements, this.page.appState.viewBackgroundColor) !== fingerprint(page.elements, page.appState.viewBackgroundColor)) this.saver.changed(this.page);
  }

  private async combine(remote: PageFile): Promise<void> {
    const files = this.canvas ? await this.images.load(this.path, remote.elements, this.canvas.getFiles()) : [];
    // Read the canvas only now: it may have changed while the images were loading.
    const { canvas } = this;
    const local = canvas ? keepDeleted(this.page.elements, canvas.getSceneElementsIncludingDeleted()) : this.page.elements;
    const elements = reconcileElements(
      local as Parameters<typeof reconcileElements>[0],
      restoreElements(remote.elements, null) as unknown as Remote,
      canvas?.getAppState() ?? ({} as AppState),
    );
    const theirs = remote.appState.viewBackgroundColor;
    const viewBackgroundColor = theirs === this.savedBackground ? (canvas?.getAppState() ?? this.page.appState).viewBackgroundColor : theirs;
    this.savedBackground = theirs;
    this.page = { ...this.page, folio: mergeHeads(this.page.folio, remote.folio), elements, appState: { viewBackgroundColor } };
    if (!canvas) return;
    this.seen = fingerprint(elements, viewBackgroundColor);
    canvas.addFiles(files);
    canvas.updateScene({ elements, appState: { viewBackgroundColor }, captureUpdate: CaptureUpdateAction.NEVER });
  }

  /** Brings an earlier version back. What's here now goes into the history first, so this can be undone there too. */
  async restore(version: PageFile): Promise<void> {
    if (!this.canvas) return;
    await this.flush();
    await vault.keepVersion(this.page);
    const files = await this.images.load(this.path, version.elements, this.canvas.getFiles());
    this.canvas.addFiles(files);
    this.canvas.updateScene({
      elements: restoreVersion(this.canvas.getSceneElementsIncludingDeleted(), restoreElements(version.elements, null)),
      appState: { viewBackgroundColor: version.appState.viewBackgroundColor },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    await this.flush();
  }
}

/** Opens a document, or continues with it if its last changes aren't saved yet. */
export async function openSession(path: string): Promise<{ session: Session; recovered: boolean; skipped: string[] }> {
  const { document, pages, skipped } = await vault.open(path);
  if (!pages[0]) throw new Error("It has no pages");
  const { page, rev, recovered } = await vault.readPage(path, pages[0].id);
  let session = sessions.get(document.id);
  if (session) {
    session.path = path;
    await session.takeOver(page, rev);
  } else {
    session = new Session(document.id, path, page, rev);
    sessions.set(document.id, session);
    announce();
  }
  return { session, recovered, skipped };
}

const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Saves everything, or what's in this document or folder. Rejects if something can't be saved. */
export async function saveAll(within?: string): Promise<void> {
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
