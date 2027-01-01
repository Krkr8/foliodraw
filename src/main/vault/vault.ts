import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, readFileSync, type Dirent } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { generateNKeysBetween } from "fractional-indexing";
import { DamagedPage, parsePage } from "../../shared/checkPage";
import { joinCounts } from "../../shared/marks";
import { mergeHeads, mergeNotebook } from "../../shared/stamped";
import { A4 } from "../../shared/strip";
import type {
  Asset,
  AssetPart,
  DeletedPage,
  DocumentFile,
  DocumentKind,
  LoadedPage,
  OpenDocument,
  PageChange,
  PageFile,
  PageHead,
  PageSize,
  PaperStyle,
  PdfPlace,
  SaveResult,
  Side,
  Stamped,
  TreeNode,
  Version,
} from "../../shared/types";
import { FileChanged, makeFolderIn, renameWithRetry, writeAtomic } from "./atomicWrite";
import { History } from "./history";
import { checkId, isId } from "./ids";
import { BadName, checkName, DOCUMENT_ENDING, nameKey, usableName } from "./names";
import { headIn, readHead } from "./pageHead";
import { emptyPage, PageLists } from "./pageLists";
import { byPosition, positionAfter, positionsAfter } from "../../shared/positions";

/** FolioDraw's own folder inside the vault. */
export const OWN_FOLDER = ".foliodraw";

const IMAGE_ENDINGS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "image/jfif": "jfif",
  // Excalidraw's word for a file whose kind it doesn't know.
  "application/octet-stream": "bin",
};

/** Marks damaged pages that were put aside. */
const DAMAGED = ".damaged-";
/** Documents that are being made. */
export const UNFINISHED = ".new-";
const LEFTOVER_AFTER_MS = 24 * 60 * 60 * 1000;
/** On Windows these could lead out of the vault; on Linux they're ordinary letters. */
const NOT_IN_PATHS = process.platform === "win32" ? /[\\:]/ : /\0/;

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const isDocument = (path: string) => path.endsWith(DOCUMENT_ENDING);
const displayName = (path: string) => (isDocument(path) ? basename(path, DOCUMENT_ENDING) : basename(path));
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

const digest = (text: string) => createHash("sha256").update(text).digest("base64");

/** `head` is what the file says about the page, if it can be read. */
type Found = { conflict: PageFile; rev: string } | { replaces: string | null; head?: PageHead };

/** `isUntouched`: a page of a PDF that has no file of its own, because nobody has changed it yet. */
type Read = LoadedPage & { isUntouched?: boolean };

/** Reads without waiting for anything else in between; null if there's no file. */
function digestNow(file: string): string | null {
  try {
    return digest(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** They come from the window, and a wrong one would make a document that can't be shown. */
function checkSizes(sizes: readonly PageSize[]) {
  if (!sizes.length) throw new Error("That PDF has no pages");
  for (const { width, height } of sizes) if (![width, height].every((side) => Number.isFinite(side) && side > 0)) throw new Error("A page of that PDF has no usable size");
}

/**
 * The user's folder of documents. Paths are relative to it, with `/` between
 * names on every system. Methods that change a path return the new one.
 */
export class Vault {
  /** What each page held when we last saved it, to tell our own changes from others'. */
  private readonly written = new Map<string, string>();

  private readonly history: History;
  private readonly lists = new PageLists();

  /** What's going on with each page or document, so changes to the same one wait for each other. */
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    readonly root: string,
    /** Sync can find out that another computer has the same one. */
    public deviceId: string,
    private readonly now: () => number = Date.now,
  ) {
    this.history = new History(join(root, OWN_FOLDER, "history"), now);
  }

  private inTurn<T>(key: string, action: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(key) ?? Promise.resolve()).then(action, action);
    this.turns.set(key, turn);
    const leave = () => void (this.turns.get(key) === turn && this.turns.delete(key));
    turn.then(leave, leave);
    return turn;
  }

  /** Waits until everything that was started is done. */
  async idle(): Promise<void> {
    while (this.turns.size) await Promise.allSettled(this.turns.values());
  }

  private stamp<T>(v: T, before?: Stamped<T>): Stamped<T> {
    return { v, n: (before?.n ?? 0) + 1, d: this.deviceId };
  }

  /** Stamps the details that really change and leaves the others as they are. */
  private stampChanges<T extends object>(details: T, changes: object): T {
    const changed = { ...details } as Record<string, Stamped<unknown>>;
    for (const [name, v] of Object.entries(changes)) {
      if (v !== undefined && JSON.stringify(changed[name]?.v) !== JSON.stringify(v)) changed[name] = this.stamp(v, changed[name]);
    }
    return changed as T;
  }

  /** Leaves out what can't be read. */
  async tree(): Promise<TreeNode[]> {
    return this.nodesIn("", await readdir(this.root, { withFileTypes: true }));
  }

  private async nodesIn(folder: string, entries: Dirent[]): Promise<TreeNode[]> {
    const nodes = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map(async (entry): Promise<TreeNode[]> => {
          const path = inside(folder, entry.name);
          try {
            if (!isDocument(path)) {
              const children = await readdir(this.locate(path), { withFileTypes: true });
              return [{ type: "folder", name: entry.name, path, children: await this.nodesIn(path, children) }];
            }
            const [document, modified] = await Promise.all([this.readDocument(path).catch(() => null), this.modified(path)]);
            return [{ type: "document", name: displayName(path), path, id: document?.id ?? "", kind: document?.kind ?? "whiteboard", modified }];
          } catch (error) {
            console.warn("A folder in the vault can't be read:", (error as NodeJS.ErrnoException).code);
            return [];
          }
        }),
    );
    return nodes.flat().sort((a, b) => (a.type === b.type ? naturalOrder.compare(a.name, b.name) : a.type === "folder" ? -1 : 1));
  }

  private async pathsOf(docId: string): Promise<string[]> {
    const find = (nodes: TreeNode[]): string[] => nodes.flatMap((node) => (node.type === "folder" ? find(node.children) : node.id === docId ? [node.path] : []));
    return docId ? find(await this.tree()) : [];
  }

  /**
   * For sync: the paths of all documents by id, and of what can't be read. As
   * long as there's any of that, a document that isn't there may still be.
   */
  async documents(): Promise<{ paths: Map<string, string[]>; unreadable: string[] }> {
    const paths = new Map<string, string[]>();
    const unreadable: string[] = [];
    const look = async (folder: string): Promise<void> => {
      const entries = await readdir(this.locateFolder(folder), { withFileTypes: true }).catch((error) => {
        // Renamed or deleted since its own folder was read.
        if (error.code === "ENOENT" && folder) return [];
        if (!folder) throw error;
        return (unreadable.push(folder), []);
      });
      await Promise.all(
        entries.map(async (entry) => {
          if (!entry.isDirectory() || entry.name.startsWith(".")) return;
          const path = inside(folder, entry.name);
          if (!isDocument(path)) return look(path);
          try {
            const { id } = await this.readDocument(path);
            if (!isId(id)) unreadable.push(path);
            else paths.set(id, [...(paths.get(id) ?? []), path].sort());
          } catch (error) {
            // Without pages, it's a folder that only has a document's name.
            const isIt = (error as NodeJS.ErrnoException).code !== "ENOENT" || (await stat(join(this.locate(path), "pages")).then(() => true, () => false));
            if (isIt) unreadable.push(path);
          }
        }),
      );
    };
    await look("");
    return { paths, unreadable };
  }

  /** Where the document with this id is now, whatever its name. */
  async pathOf(docId: string): Promise<string | null> {
    return (await this.pathsOf(docId))[0] ?? null;
  }

  async createFolder(parent: string, name: string): Promise<string> {
    const path = await this.free(parent, name, false);
    await mkdir(this.locate(path));
    return path;
  }

  private newPage(document: DocumentFile, position: string, details: { size?: PageSize; paper?: PaperStyle | null; pdf?: PdfPlace } = {}): PageFile {
    const { notebook } = document;
    return emptyPage({
      format: 1,
      id: randomUUID(),
      docId: document.id,
      position: this.stamp(position),
      deleted: this.stamp(false),
      ...(notebook && { size: this.stamp(details.size ?? notebook.size.v), paper: this.stamp(details.paper ?? null) }),
      ...(details.pdf && { pdf: details.pdf }),
    });
  }

  private newDocument(kind: DocumentKind, size: PageSize = A4): DocumentFile {
    return {
      format: 1,
      id: randomUUID(),
      kind,
      createdAt: Date.now(),
      ...(kind !== "whiteboard" && { notebook: { side: this.stamp<Side>("left"), paper: this.stamp<PaperStyle>("grid"), size: this.stamp(size) } }),
    };
  }

  async createDocument(parent: string, name: string, kind: DocumentKind = "whiteboard"): Promise<string> {
    const document = this.newDocument(kind);
    const page = this.newPage(document, "a0");
    return this.make(parent, () => this.free(parent, name, true), document, async (temp) => writeAtomic(join(temp, "pages", `${page.folio.id}.json`), JSON.stringify(page)));
  }

  /**
   * Makes a document from a PDF, given as its bytes or where it is, with a page
   * for each of its pages. Nobody typed the name, so it's changed if it can't be used.
   */
  async importPdf(parent: string, name: string, source: Uint8Array | string, sizes: readonly PageSize[]): Promise<string> {
    checkSizes(sizes);
    const document = this.newDocument("pdf", sizes[0]);
    return this.make(parent, () => this.freeFor(parent, usableName(name, "PDF")), document, async (temp) => {
      const file = await this.keepPdf(join(temp, "assets"), source);
      const positions = generateNKeysBetween(null, null, sizes.length);
      await this.lists.write(temp, document.id, this.pagesOf(document, file, sizes, positions));
    });
  }

  private pagesOf(document: DocumentFile, file: string, sizes: readonly PageSize[], positions: string[]): PageHead[] {
    return sizes.map((size, i) => this.newPage(document, positions[i]!, { size, pdf: { file, page: i + 1 } }).folio);
  }

  /** Stores a PDF under the digest of what's in it, which is its id. */
  private async keepPdf(assets: string, source: Uint8Array | string): Promise<string> {
    const temp = join(assets, `.${randomUUID()}.tmp`);
    try {
      if (typeof source === "string") {
        await copyFile(source, temp, constants.COPYFILE_FICLONE);
        await chmod(temp, 0o644); // the original may be write-protected
      } else await writeFile(temp, source);
      const hash = createHash("sha256");
      await pipeline(createReadStream(temp), hash);
      const id = hash.digest("hex");
      const file = await open(temp, "r+");
      try {
        await file.sync();
      } finally {
        await file.close();
      }
      // The same file again, for example inserted twice.
      if ((await readdir(assets)).includes(`${id}.pdf`)) await rm(temp);
      else await renameWithRetry(temp, join(assets, `${id}.pdf`));
      return id;
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  /** Writes a new document and returns its path. From the first moment, `idle` waits for it. */
  private make(parent: string, findPath: () => Promise<string>, document: DocumentFile, fill: (temp: string) => Promise<void>): Promise<string> {
    return this.inTurn(document.id, async () => {
      const path = await findPath();
      // Made under a hidden name first, so a half-made document never shows up.
      const temp = join(this.locateFolder(parent), `${UNFINISHED}${document.id}`);
      try {
        await mkdir(join(temp, "pages"), { recursive: true });
        await mkdir(join(temp, "assets"));
        await writeAtomic(join(temp, "document.json"), JSON.stringify(document));
        await fill(temp);
        await renameWithRetry(temp, this.locate(path));
        return path;
      } catch (error) {
        await rm(temp, { recursive: true, force: true });
        throw error;
      }
    });
  }

  /** Opens a document: what it is and which pages it has. Their shapes come with `readPage`. */
  async open(path: string): Promise<OpenDocument> {
    const document = await this.ownIds(path, await this.readDocument(path));
    const folder = join(this.locate(path), "pages");
    const skipped: string[] = [];
    // The list first: a page that gets its own file in the meantime is in one of them.
    const { pages: listed, unreadable } = await this.lists.read(this.locate(path), document.id);
    let problem: unknown;
    const names = await readdir(folder);
    for (const name of names) listed.delete(name.slice(0, -".json".length));
    const heads = await Promise.all(
      names
        .filter((name) => name.endsWith(".json") && !name.startsWith(".") && !name.includes(DAMAGED))
        .map(async (name): Promise<PageHead[]> => {
          const pageId = name.slice(0, -".json".length);
          // Names like "<id>-LAPTOP.json" or "<id>.sync-conflict-….json" are other programs' second copies.
          const head = isId(pageId)
            ? await this.headOf(join(folder, name), pageId).catch((error) => {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return; // just taken away
                problem = error;
                unreadable.push(pageId);
              })
            : null;
          if (head === undefined) return [];
          if (head?.id !== pageId || head.docId !== document.id) return (skipped.push(name), []);
          return [head];
        }),
    );
    const pages = [...heads.flat(), ...listed.values()];
    if (!pages.length) throw problem ?? new DamagedPage("None of its pages can be read");
    const there = pages.filter((page) => !page.deleted.v).sort(byPosition);
    if (!there.length) {
      if (problem) throw problem;
      // Two devices can each delete the other's last page.
      const { size, paper } = pages[0]!;
      there.push((await this.writeNewPage(path, document, "a0", { size: size?.v, paper: paper?.v })).head);
    }
    return { path, document, pages: there, skipped: skipped.sort(), unreadable: unreadable.sort() };
  }

  /** Deleted pages stay in the notebook's folder. The last one deleted comes first. */
  async deletedPages(path: string): Promise<DeletedPage[]> {
    const folder = join(this.locate(path), "pages");
    const { id } = await this.readDocument(path);
    const pages = await Promise.all(
      (await readdir(folder)).map(async (name): Promise<DeletedPage[]> => {
        const pageId = name.replace(/\.json$/, "");
        if (!isId(pageId)) return [];
        try {
          const head = await readHead(join(folder, name));
          return head.deleted.v && head.id === pageId && head.docId === id ? [{ head, time: (await stat(join(folder, name))).mtimeMs }] : [];
        } catch {
          return []; // there may be others
        }
      }),
    );
    return pages.flat().sort((a, b) => b.time - a.time);
  }

  /** A page's details. For a damaged page they come from its history, like the page itself when it's read. */
  private async headOf(file: string, pageId: string): Promise<PageHead | null> {
    try {
      // Another program may be in the middle of writing it.
      return await readHead(file).catch(() => wait(300).then(() => readHead(file)));
    } catch (error) {
      if (!(error instanceof DamagedPage)) throw error;
      for (const { id } of await this.history.list(pageId)) {
        const page = await this.history.read(pageId, id).catch(() => null);
        if (page) return page.folio;
      }
      return null;
    }
  }

  /** Reads one page as it is on disk. */
  private async read(docPath: string, pageId: string): Promise<Read> {
    try {
      const text = await readFile(this.locate(`${docPath}/pages/${checkId(pageId)}.json`), "utf8");
      return { page: parsePage(text), rev: digest(text), recovered: false };
    } catch (error) {
      const page = (error as NodeJS.ErrnoException).code === "ENOENT" && (await this.untouched(docPath, pageId));
      if (!page) throw error;
      return { page, rev: digest(JSON.stringify(page)), recovered: false, isUntouched: true };
    }
  }

  private async untouched(docPath: string, pageId: string): Promise<PageFile | null> {
    const { pages } = await this.lists.read(this.locate(docPath), (await this.readDocument(docPath)).id);
    const head = pages.get(pageId);
    return head ? emptyPage(head) : null;
  }

  private async readOrRecover(docPath: string, pageId: string): Promise<Read> {
    try {
      return await this.read(docPath, pageId).catch(() => wait(300).then(() => this.read(docPath, pageId)));
    } catch (error) {
      const recovered = error instanceof DamagedPage && (await this.recover(docPath, pageId));
      if (!recovered) throw error;
      return recovered;
    }
  }

  /** Reads a page, and brings a damaged one back from its history. */
  async readPage(docPath: string, pageId: string): Promise<LoadedPage> {
    const { isUntouched, ...loaded } = await this.inTurn(checkId(pageId), () => this.readOrRecover(docPath, pageId));
    if (!isUntouched) this.recordLater(loaded.page);
    return loaded;
  }

  /** What a page's file holds, for a picture of it; empty for a page nobody has changed. */
  async pageText(docPath: string, pageId: string): Promise<string> {
    return this.inTurn(checkId(pageId), () =>
      readFile(this.locate(`${docPath}/pages/${pageId}.json`), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      }),
    );
  }

  /** Reads a page that's already open, unless its file still holds what `rev` stands for. */
  async readPageIfChanged(docPath: string, pageId: string, rev: string): Promise<LoadedPage | null> {
    const { isUntouched, ...loaded } = await this.inTurn(checkId(pageId), () => this.read(docPath, pageId));
    if (loaded.rev === rev) return null;
    // It had a file of its own, which is gone. The page isn't empty because of that.
    if (isUntouched) throw Object.assign(new Error("ENOENT: the page's file is gone"), { code: "ENOENT" });
    if (loaded.rev !== this.written.get(`${docPath}/pages/${pageId}.json`)) this.recordLater(loaded.page);
    return loaded;
  }

  /** Nobody waits for this, so pages show up sooner. */
  private recordLater(page: PageFile) {
    void this.inTurn(page.folio.id, () => this.remember(() => this.history.record(page)));
  }

  /**
   * Saves a page. With `rev`, only if the file still holds that: otherwise
   * another program changed it, and its version is returned instead. Without
   * `rev`, it replaces whatever is there. Details of the page that are newer in
   * the file stay.
   */
  writePage(docPath: string, page: PageFile, rev?: string): Promise<SaveResult> {
    return this.inTurn(checkId(page.folio.id), () => this.write(docPath, page, rev));
  }

  private async write(docPath: string, page: PageFile, rev?: string): Promise<SaveResult> {
    const path = `${docPath}/pages/${checkId(page.folio.id)}.json`;
    if ((await this.readDocument(docPath)).id !== page.folio.docId) throw new Error("That page belongs to another document");
    const file = this.locate(path);
    for (let tries = 1; ; tries++) {
      const found = await (rev === undefined ? this.whateverIsThere(file) : this.changedSince(docPath, page.folio.id, rev));
      if ("conflict" in found) return found;
      const saved = found.head ? { ...page, folio: mergeHeads(page.folio, found.head) } : page;
      const text = JSON.stringify(saved);
      this.written.set(path, digest(text));
      try {
        // Asked again right before the new file takes its place: writing it takes a moment.
        await writeAtomic(file, text, () => digestNow(file) === found.replaces);
      } catch (error) {
        if (!(error instanceof FileChanged) || tries === 5) throw error;
        continue;
      }
      await this.remember(() => this.history.recordNowAndThen(saved));
      return { rev: digest(text) };
    }
  }

  private async whateverIsThere(file: string): Promise<Found> {
    const text = await readFile(file, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (text === null) return { replaces: null };
    try {
      return { replaces: digest(text), head: headIn(text) };
    } catch {
      return { replaces: digest(text) };
    }
  }

  /** Adds a page after another one, or as the first. The new page comes first in the result; others may have moved. */
  async addPage(docPath: string, after: string | null, details?: { size?: PageSize; paper?: PaperStyle | null }): Promise<[PageChange, ...PageChange[]]> {
    return this.inTurn(docPath, async () => {
      const { document, pages } = await this.open(docPath);
      const { position, moved } = positionAfter(pages, after);
      const others = await this.reposition(docPath, moved);
      return [await this.writeNewPage(docPath, document, position, details), ...others];
    });
  }

  /** Adds a page for each page of a PDF, after another page or first. They come first in the result; others may have moved. */
  async insertPdf(docPath: string, after: string | null, source: Uint8Array | string, sizes: readonly PageSize[]): Promise<PageChange[]> {
    checkSizes(sizes);
    return this.inTurn(docPath, async () => {
      const { document, pages } = await this.open(docPath);
      if (!document.notebook) throw new Error("That isn't a notebook");
      const { positions, moved } = positionsAfter(pages, after, sizes.length);
      const assets = await makeFolderIn(this.locate(docPath), "assets");
      const file = await this.keepPdf(assets, source);
      const others = await this.reposition(docPath, moved);
      const added = this.pagesOf(document, file, sizes, positions);
      const { name, text } = await this.lists.write(this.locate(docPath), document.id, added);
      this.written.set(`${docPath}/${name}`, digest(text));
      return [...added.map((head) => ({ head, rev: digest(JSON.stringify(emptyPage(head))) })), ...others];
    });
  }

  private async writeNewPage(docPath: string, document: DocumentFile, position: string, details?: { size?: PageSize; paper?: PaperStyle | null }): Promise<PageChange> {
    const page = this.newPage(document, position, details);
    const text = JSON.stringify(page);
    const path = `${docPath}/pages/${page.folio.id}.json`;
    this.written.set(path, digest(text));
    await writeAtomic(this.locate(path), text);
    return { head: page.folio, rev: digest(text) };
  }

  /** Puts a page after another one, or first. Returns every page that got a new position. */
  async movePage(docPath: string, pageId: string, after: string | null): Promise<PageChange[]> {
    if (after === pageId) return [];
    return this.inTurn(docPath, async () => {
      const { pages } = await this.open(docPath);
      const { position, moved } = positionAfter(pages.filter((page) => page.id !== pageId), after);
      return this.reposition(docPath, [...moved, { id: pageId, position }]);
    });
  }

  private async reposition(docPath: string, pages: { id: string; position: string }[]): Promise<PageChange[]> {
    const changed: PageChange[] = [];
    // The last one first: if this stops halfway, the order is still the old one.
    for (const { id, position } of pages.toReversed()) changed.push(await this.changeHead(docPath, id, { position }));
    return changed;
  }

  changePage(docPath: string, pageId: string, changes: { deleted?: boolean; paper?: PaperStyle | null }): Promise<PageChange> {
    return this.changeHead(docPath, pageId, changes);
  }

  private changeHead(docPath: string, pageId: string, changes: { position?: string; deleted?: boolean; paper?: PaperStyle | null }): Promise<PageChange> {
    return this.inTurn(checkId(pageId), async () => {
      for (let tries = 0; tries < 5; tries++) {
        const { page, rev } = await this.readOrRecover(docPath, pageId);
        const head = this.stampChanges(page.folio, changes);
        // Whoever wrote something on it that isn't in this file yet gets the page back.
        if (changes.deleted && head.edits) head.seen = joinCounts(head.seen, head.edits);
        const result = await this.write(docPath, { ...page, folio: head }, rev);
        if (!("conflict" in result)) return { head, rev: result.rev, was: rev };
      }
      throw new Error("Another program keeps changing this file");
    });
  }

  /** For sync: takes over what's newer in another device's notebook. */
  takeNotebook(docPath: string, theirs: NonNullable<DocumentFile["notebook"]>): Promise<NonNullable<DocumentFile["notebook"]>> {
    return this.inTurn(docPath, async () => {
      const document = await this.readDocument(docPath);
      if (!document.notebook) throw new Error("That isn't a notebook");
      const notebook = mergeNotebook(document.notebook, theirs);
      if (JSON.stringify(notebook) !== JSON.stringify(document.notebook)) await writeAtomic(join(this.locate(docPath), "document.json"), JSON.stringify({ ...document, notebook }));
      return notebook;
    });
  }

  /** Changes what applies to the whole notebook. */
  changeNotebook(docPath: string, changes: { side?: Side; paper?: PaperStyle; size?: PageSize }): Promise<DocumentFile> {
    return this.inTurn(docPath, async () => {
      const document = await this.readDocument(docPath);
      if (!document.notebook) throw new Error("That isn't a notebook");
      const changed: DocumentFile = { ...document, notebook: this.stampChanges(document.notebook, changes) };
      const text = JSON.stringify(changed);
      this.written.set(`${docPath}/document.json`, digest(text));
      await writeAtomic(join(this.locate(docPath), "document.json"), text);
      return changed;
    });
  }

  /** What another program put there since `rev`, or else what may be replaced: a digest, or null for no file. */
  private async changedSince(docPath: string, pageId: string, rev: string): Promise<Found> {
    const file = this.locate(`${docPath}/pages/${pageId}.json`);
    const read = async (): Promise<Found> => {
      const text = await readFile(file, "utf8").catch((error) => {
        if (error.code === "ENOENT") return null; // deleted: saving brings it back
        throw error;
      });
      if (text === null) return { replaces: null };
      return digest(text) === rev ? { replaces: rev, head: headIn(text) } : { conflict: parsePage(text), rev: digest(text) };
    };
    const found = await read().catch(async (error): Promise<Found> => {
      if (!(error instanceof DamagedPage)) throw error;
      await wait(300); // perhaps only half-written so far
      return read().catch(async (error): Promise<Found> => {
        if (!(error instanceof DamagedPage)) throw error;
        const aside = this.asideName(file);
        await copyFile(file, aside);
        return { replaces: digest(await readFile(aside, "utf8")) };
      });
    });
    // Combining keeps one version of each shape, so the other program's stays here in full.
    if ("conflict" in found) await this.remember(() => this.history.record(found.conflict));
    return found;
  }

  /**
   * A document copied outside FolioDraw has the original's ids, and the two
   * would share one history. The newer one gets ids of its own.
   */
  private async ownIds(path: string, document: DocumentFile): Promise<DocumentFile> {
    const others = (await this.pathsOf(document.id)).filter((other) => other !== path);
    if (!others.length) return document;
    const born = async (path: string) => (await stat(join(this.locate(path), "document.json"))).birthtimeMs;
    const mine = await born(path);
    if (!(await Promise.all(others.map(born))).some((other) => other < mine)) return document;

    const folder = join(this.locate(path), "pages");
    const copy: DocumentFile = { ...document, id: randomUUID() };
    const names = await readdir(folder);
    const { pages: listed, names: oldLists } = await this.lists.read(this.locate(path), document.id);
    for (const name of names) listed.delete(name.slice(0, -".json".length));
    if (listed.size) {
      const own = [...listed.values()].map((head) => ({ ...head, id: randomUUID(), docId: copy.id }));
      await this.lists.write(this.locate(path), copy.id, own);
    }
    const old: string[] = [];
    for (const name of names) {
      const pageId = name.slice(0, -".json".length);
      if (!name.endsWith(".json") || !isId(pageId)) continue;
      // The shared history is still the copy's best source for a damaged page.
      const { page } = await this.readOrRecover(path, pageId).catch(() => ({ page: null }));
      if (page?.folio.id !== pageId || page.folio.docId !== document.id) continue;
      const id = randomUUID();
      await writeAtomic(join(folder, `${id}.json`), JSON.stringify({ ...page, folio: { ...page.folio, id, docId: copy.id } }));
      old.push(name);
    }
    // The document's own id comes last: until then, the old pages count and the new ones don't.
    await writeAtomic(join(this.locate(path), "document.json"), JSON.stringify(copy));
    for (const name of old) await rm(join(folder, name));
    for (const name of oldLists) await rm(join(this.locate(path), name));
    return copy;
  }

  versions(pageId: string): Promise<Version[]> {
    return this.inTurn(checkId(pageId), () => this.history.list(pageId));
  }

  readVersion(pageId: string, id: string): Promise<PageFile> {
    return this.history.read(pageId, id);
  }

  /** Adds a page to its history as it is, before something big changes, or as it would be if another device hadn't won. */
  keepVersion(page: PageFile, isConflict = false): Promise<void> {
    return this.inTurn(page.folio.id, () => this.history.record(page, isConflict));
  }

  /** Clears out old versions, and what's left of imports that never ended, for example because the power went out. */
  async tidy(): Promise<void> {
    await this.remember(() => this.history.prune());
    await this.remember(() => this.clearLeftovers(this.root));
  }

  private async clearLeftovers(folder: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const isLeftover = entry.isDirectory() ? entry.name.startsWith(UNFINISHED) : /^\..+\.tmp$/.test(entry.name);
      // Another device may be importing into the same folder right now.
      if (isLeftover && this.now() - (await stat(path)).mtimeMs > LEFTOVER_AFTER_MS) await rm(path, { recursive: true, force: true });
      else if (entry.isDirectory() && !entry.name.startsWith(".")) {
        const inside = isDocument(entry.name) ? join(path, "assets") : path;
        await this.clearLeftovers(inside).catch(() => {}); // the others can still be cleared
      }
    }
  }

  /** True if the page at this path is exactly what we last saved there. */
  async wroteLast(path: string): Promise<boolean> {
    const expected = this.written.get(path);
    if (!expected) return false;
    return digest(await readFile(this.locate(path), "utf8").catch(() => "")) === expected;
  }

  /** Images never change once written, so an existing one is left alone. */
  async addAsset(docPath: string, fileId: string, mime: string, bytes: Uint8Array): Promise<void> {
    const ending = IMAGE_ENDINGS[mime];
    if (!ending) throw new Error("That kind of image isn't supported");
    if (await this.findAsset(docPath, fileId)) return;
    const folder = await makeFolderIn(this.locate(docPath), "assets");
    await writeAtomic(join(folder, `${checkId(fileId)}.${ending}`), bytes);
  }

  async readAsset(docPath: string, fileId: string): Promise<Asset> {
    const name = await this.findAsset(docPath, fileId);
    const mime = Object.keys(IMAGE_ENDINGS).find((type) => name?.endsWith(`.${IMAGE_ENDINGS[type]}`));
    if (!name || !mime) throw new Error("That image is missing");
    return { mime, bytes: new Uint8Array(await readFile(join(this.locate(docPath), "assets", name))) };
  }

  /** Where a file of a document is, for reading. */
  async assetPath(docPath: string, fileId: string): Promise<string> {
    const name = await this.findAsset(docPath, fileId);
    if (!name) throw new Error("That file is missing");
    return join(this.locate(docPath), "assets", name);
  }

  /** Part of a file, for those that are too large to read at once. */
  async readAssetPart(docPath: string, fileId: string, from: number, to: number): Promise<AssetPart> {
    const file = await open(await this.assetPath(docPath, fileId), "r");
    try {
      const { size } = await file.stat();
      const bytes = new Uint8Array(Math.max(0, Math.min(to, size) - from));
      let done = 0;
      while (done < bytes.length) {
        const { bytesRead } = await file.read(bytes, done, bytes.length - done, from + done);
        if (!bytesRead) break;
        done += bytesRead;
      }
      return { bytes: bytes.subarray(0, done), size };
    } finally {
      await file.close();
    }
  }

  async rename(path: string, name: string): Promise<string> {
    const to = await this.free(parentOf(path), name, isDocument(path), path);
    if (to !== path) await renameWithRetry(this.locate(path), this.locate(to));
    return to;
  }

  async move(path: string, folder: string): Promise<string> {
    if (folder === path || folder.startsWith(`${path}/`)) throw new BadName("A folder can't go inside itself.");
    if (folder === parentOf(path)) return path;
    const to = await this.free(folder, displayName(path), isDocument(path));
    await renameWithRetry(this.locate(path), this.locate(to));
    return to;
  }

  /** Moves a document or folder to the vault's trash; nothing is deleted. Returns its folder there. */
  async trash(path: string): Promise<string> {
    const from = this.locate(path);
    const to = join(this.root, OWN_FOLDER, "trash", new Date().toISOString().replace(/[:.]/g, "-"), path);
    await stat(from);
    await mkdir(dirname(to), { recursive: true });
    await renameWithRetry(from, to);
    return to;
  }

  /** Where a document is in the vault's trash, for `takeBack`; the one deleted last, if there are several. */
  async inTrash(docId: string): Promise<string | null> {
    const trash = join(this.root, OWN_FOLDER, "trash");
    const look = async (folder: string): Promise<string | null> => {
      for (const entry of (await readdir(folder, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name > b.name ? -1 : 1))) {
        if (!entry.isDirectory()) continue;
        const path = join(folder, entry.name);
        const isIt = async () => JSON.parse(await readFile(join(path, "document.json"), "utf8")).id === docId;
        const found = isDocument(entry.name) ? (await isIt().catch(() => false)) && path : await look(path);
        if (found) return found;
      }
      return null;
    };
    return look(trash);
  }

  /** For sync: puts a document from outside the vault's folders at a place, or next to it with a number if that's taken. */
  async putIn(from: string, folder: string, name: string): Promise<string> {
    await mkdir(this.locateFolder(folder), { recursive: true });
    const path = await this.freeFor(folder, name);
    await renameWithRetry(from, this.locate(path));
    return this.asOnDisk(path);
  }

  /** Whether `Uni` and `uni` are the same folder in this vault, as on Windows. */
  ignoresCapitals(): Promise<boolean> {
    return (this.capitals ??= Promise.all([OWN_FOLDER, OWN_FOLDER.toUpperCase()].map((name) => stat(join(this.root, name)).then(({ ino }) => ino, () => null))).then(([own, other]) => {
      if (own === null) this.capitals = undefined; // nothing to tell it by yet
      return own !== null && own === other;
    }));
  }
  private capitals: Promise<boolean> | undefined;

  /** A path with the capitals its folders really have. */
  async asOnDisk(path: string): Promise<string> {
    if (!(await this.ignoresCapitals())) return path;
    let found = "";
    for (const part of path.split("/")) {
      const names = await readdir(this.locateFolder(found)).catch(() => [] as string[]);
      const name = names.includes(part) ? part : (names.find((name) => nameKey(name) === nameKey(part)) ?? part);
      found = found ? `${found}/${name}` : name;
    }
    return found;
  }

  /** Whether something in its folder has this name, as Windows sees it. */
  async isTaken(path: string): Promise<boolean> {
    const names = await readdir(this.locateFolder(parentOf(path))).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return names.some((name) => nameKey(name) === nameKey(basename(path)));
  }

  private asideName(file: string): string {
    return file.replace(/\.json$/, `${DAMAGED}${this.now()}.json`);
  }

  /** Puts the newest recorded version in place of a damaged page, which is kept under another name. */
  private async recover(docPath: string, pageId: string): Promise<LoadedPage | null> {
    const docId = (await this.readDocument(docPath)).id;
    for (const { id } of await this.history.list(pageId)) {
      const page = await this.history.read(pageId, id).catch(() => null);
      if (page?.folio.docId !== docId) continue;
      const file = this.locate(`${docPath}/pages/${pageId}.json`);
      // A copy, so the page is never gone, not even if the next step fails.
      await copyFile(file, this.asideName(file));
      await this.write(docPath, page);
      return { ...(await this.read(docPath, pageId)), recovered: true };
    }
    return null;
  }

  /** History is a safety net: a problem with it must not stop the actual work. */
  private async remember(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      console.warn("Version history:", (error as NodeJS.ErrnoException).code ?? (error as Error).name);
    }
  }

  /** The real place of a path, which must be inside the vault and not hidden. */
  locate(path: string): string {
    const parts = path.split("/");
    if (parts.some((part) => !part || part.startsWith(".") || NOT_IN_PATHS.test(part))) throw new Error("That isn't in the vault");
    return join(this.root, ...parts);
  }

  private locateFolder(path: string): string {
    return path ? this.locate(path) : this.root;
  }

  /** The path for a new name in a folder, if nothing else there has that name. */
  private async free(parent: string, name: string, document: boolean, except?: string): Promise<string> {
    const wanted = checkName(name) + (document ? DOCUMENT_ENDING : "");
    const taken = await readdir(this.locateFolder(parent));
    const clash = taken.find((other) => nameKey(other) === nameKey(wanted) && inside(parent, other) !== except);
    if (clash) throw new BadName(`There's already something named ${displayName(clash)} here.`);
    return inside(parent, wanted);
  }

  /** The path for a new document that may get a number after its name. */
  private async freeFor(parent: string, name: string): Promise<string> {
    const taken = new Set((await readdir(this.locateFolder(parent))).map(nameKey));
    let numbered = name;
    for (let number = 2; taken.has(nameKey(numbered + DOCUMENT_ENDING)); number++) numbered = `${name} ${number}`;
    return this.free(parent, numbered, true);
  }

  private async readDocument(path: string): Promise<DocumentFile> {
    return JSON.parse(await readFile(join(this.locate(path), "document.json"), "utf8"));
  }

  private async modified(path: string): Promise<number> {
    const newestIn = async (folder: string) => {
      const times = await Promise.all((await readdir(folder)).map(async (name) => (await stat(join(folder, name))).mtimeMs));
      return times.reduce((newest, time) => Math.max(newest, time), 0);
    };
    const times = await Promise.all(["pages", "lists"].map((name) => newestIn(join(this.locate(path), name)).catch(() => 0)));
    return Math.max(...times);
  }

  private async findAsset(docPath: string, fileId: string): Promise<string | undefined> {
    checkId(fileId);
    const names = await readdir(join(this.locate(docPath), "assets")).catch(() => []);
    return names.find((name) => name.startsWith(`${fileId}.`));
  }
}
