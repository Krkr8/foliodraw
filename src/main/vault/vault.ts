import { createHash, randomUUID } from "node:crypto";
import { readFileSync, type Dirent } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { DamagedPage, parsePage } from "../../shared/checkPage";
import type { Asset, DocumentFile, LoadedPage, OpenDocument, PageFile, SaveResult, TreeNode, Version } from "../../shared/types";
import { FileChanged, renameWithRetry, writeAtomic } from "./atomicWrite";
import { History } from "./history";
import { checkId, isId } from "./ids";
import { BadName, checkName, DOCUMENT_ENDING, nameKey } from "./names";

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
/** On Windows these could lead out of the vault; on Linux they're ordinary letters. */
const NOT_IN_PATHS = process.platform === "win32" ? /[\\:]/ : /\0/;

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const isDocument = (path: string) => path.endsWith(DOCUMENT_ENDING);
const displayName = (path: string) => (isDocument(path) ? basename(path, DOCUMENT_ENDING) : basename(path));
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

const digest = (text: string) => createHash("sha256").update(text).digest("base64");

type Found = { conflict: PageFile; rev: string } | { replaces: string | null };

/** Reads without waiting for anything else in between; null if there's no file. */
function digestNow(file: string): string | null {
  try {
    return digest(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** By position, then by id, so every device shows the same order. */
function byPosition(a: PageFile, b: PageFile): number {
  const [p, q] = [a.folio.position.v, b.folio.position.v];
  if (p !== q) return p < q ? -1 : 1;
  return a.folio.id < b.folio.id ? -1 : 1;
}

/**
 * The user's folder of documents. Paths are relative to it, with `/` between
 * names on every system. Methods that change a path return the new one.
 */
export class Vault {
  /** What each page held when we last saved it, to tell our own changes from others'. */
  private readonly written = new Map<string, string>();

  private readonly history: History;

  constructor(
    readonly root: string,
    private readonly deviceId: string,
    private readonly now: () => number = Date.now,
  ) {
    this.history = new History(join(root, OWN_FOLDER, "history"), now);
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
            const [id, modified] = await Promise.all([this.readDocument(path).then((file) => file.id, () => ""), this.modified(path)]);
            return [{ type: "document", name: displayName(path), path, id, modified }];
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

  /** Where the document with this id is now, whatever its name. */
  async pathOf(docId: string): Promise<string | null> {
    return (await this.pathsOf(docId))[0] ?? null;
  }

  async createFolder(parent: string, name: string): Promise<string> {
    const path = await this.free(parent, name, false);
    await mkdir(this.locate(path));
    return path;
  }

  async createDocument(parent: string, name: string): Promise<string> {
    const path = await this.free(parent, name, true);
    const document: DocumentFile = { format: 1, id: randomUUID(), kind: "whiteboard", createdAt: Date.now() };
    const stamp = <T>(v: T) => ({ v, n: 1, d: this.deviceId });
    const page: PageFile = {
      type: "excalidraw",
      version: 2,
      source: "foliodraw",
      folio: { format: 1, id: randomUUID(), docId: document.id, position: stamp("a0"), deleted: stamp(false) },
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    };
    // Made under a hidden name first, so a half-made document never shows up.
    const temp = join(this.locateFolder(parent), `.new-${document.id}`);
    try {
      await mkdir(join(temp, "pages"), { recursive: true });
      await mkdir(join(temp, "assets"));
      await writeAtomic(join(temp, "document.json"), JSON.stringify(document));
      await writeAtomic(join(temp, "pages", `${page.folio.id}.json`), JSON.stringify(page));
      await renameWithRetry(temp, this.locate(path));
    } catch (error) {
      await rm(temp, { recursive: true, force: true });
      throw error;
    }
    return path;
  }

  /** Opens a document, and brings damaged pages back from their history. */
  async open(path: string): Promise<OpenDocument> {
    const document = await this.ownIds(path, await this.readDocument(path));
    const names = await readdir(join(this.locate(path), "pages"));
    let recovered = false;
    const skipped: string[] = [];
    const revs: Record<string, string> = {};
    const pages = await Promise.all(
      names
        .filter((name) => name.endsWith(".json") && !name.startsWith(".") && !name.includes(DAMAGED))
        .map(async (name): Promise<PageFile[]> => {
          const pageId = name.slice(0, -".json".length);
          // Names like "<id>-LAPTOP.json" or "<id>.sync-conflict-….json" are other programs' second copies.
          if (!isId(pageId)) return (skipped.push(name), []);
          let loaded: LoadedPage;
          try {
            // Another program may be in the middle of writing it.
            loaded = await this.readPage(path, pageId).catch(() => wait(300).then(() => this.readPage(path, pageId)));
          } catch (error) {
            if (!(error instanceof DamagedPage)) throw error;
            const replacement = await this.recover(path, pageId, document.id);
            if (!replacement) {
              skipped.push(name);
              return [];
            }
            recovered = true;
            loaded = replacement;
          }
          const { page, rev } = loaded;
          if (page.folio.id !== pageId || page.folio.docId !== document.id) return (skipped.push(name), []);
          revs[pageId] = rev;
          return [page];
        }),
    );
    const own = pages.flat();
    if (!own.length) throw new DamagedPage("None of its pages can be read");
    await Promise.all(own.map((page) => this.remember(() => this.history.record(page))));
    return { path, document, pages: own.filter((page) => !page.folio.deleted.v).sort(byPosition), revs, recovered, skipped };
  }

  /** Reads one page as it is on disk. */
  async readPage(docPath: string, pageId: string): Promise<LoadedPage> {
    const text = await readFile(this.locate(`${docPath}/pages/${checkId(pageId)}.json`), "utf8");
    return { page: parsePage(text), rev: digest(text) };
  }

  /**
   * Saves a page. With `rev`, only if the file still holds that: otherwise
   * another program changed it, and its version is returned instead. Without
   * `rev`, it replaces whatever is there.
   */
  async writePage(docPath: string, page: PageFile, rev?: string): Promise<SaveResult> {
    const path = `${docPath}/pages/${checkId(page.folio.id)}.json`;
    if ((await this.readDocument(docPath)).id !== page.folio.docId) throw new Error("That page belongs to another document");
    const file = this.locate(path);
    const text = JSON.stringify(page);
    for (let tries = 1; ; tries++) {
      let mayReplace: (() => boolean) | undefined;
      if (rev !== undefined) {
        const found = await this.changedSince(docPath, page.folio.id, rev);
        if ("conflict" in found) return found;
        // Again right before the new file takes its place: writing it takes a moment.
        mayReplace = () => digestNow(file) === found.replaces;
      }
      this.written.set(path, digest(text));
      try {
        await writeAtomic(file, text, mayReplace);
        break;
      } catch (error) {
        if (!(error instanceof FileChanged) || tries === 5) throw error;
      }
    }
    await this.remember(() => this.history.recordNowAndThen(page));
    return { rev: digest(text) };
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
      return digest(text) === rev ? { replaces: rev } : { conflict: parsePage(text), rev: digest(text) };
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
    const old: string[] = [];
    for (const name of await readdir(folder)) {
      const pageId = name.slice(0, -".json".length);
      if (!name.endsWith(".json") || !isId(pageId)) continue;
      // The shared history is still the copy's best source for a damaged page.
      const { page } = await this.readPage(path, pageId).catch(async () => (await this.recover(path, pageId, document.id)) ?? { page: null });
      if (page?.folio.id !== pageId || page.folio.docId !== document.id) continue;
      const id = randomUUID();
      await writeAtomic(join(folder, `${id}.json`), JSON.stringify({ ...page, folio: { ...page.folio, id, docId: copy.id } }));
      old.push(name);
    }
    // The document's own id comes last: until then, the old pages count and the new ones don't.
    await writeAtomic(join(this.locate(path), "document.json"), JSON.stringify(copy));
    for (const name of old) await rm(join(folder, name));
    return copy;
  }

  versions(pageId: string): Promise<Version[]> {
    return this.history.list(pageId);
  }

  readVersion(pageId: string, id: string): Promise<PageFile> {
    return this.history.read(pageId, id);
  }

  /** Adds a page to its history as it is, before something big changes. */
  keepVersion(page: PageFile): Promise<void> {
    return this.history.record(page);
  }

  /** Clears out old versions. */
  async tidy(): Promise<void> {
    await this.remember(() => this.history.prune());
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
    const folder = join(this.locate(docPath), "assets");
    await mkdir(folder).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    await writeAtomic(join(folder, `${checkId(fileId)}.${ending}`), bytes);
  }

  async readAsset(docPath: string, fileId: string): Promise<Asset> {
    const name = await this.findAsset(docPath, fileId);
    const mime = Object.keys(IMAGE_ENDINGS).find((type) => name?.endsWith(`.${IMAGE_ENDINGS[type]}`));
    if (!name || !mime) throw new Error("That image is missing");
    return { mime, bytes: new Uint8Array(await readFile(join(this.locate(docPath), "assets", name))) };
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

  /** Moves a document or folder to the vault's trash; nothing is deleted. */
  async trash(path: string): Promise<void> {
    const from = this.locate(path);
    const to = join(this.root, OWN_FOLDER, "trash", new Date().toISOString().replace(/[:.]/g, "-"), path);
    await stat(from);
    await mkdir(dirname(to), { recursive: true });
    await renameWithRetry(from, to);
  }

  private asideName(file: string): string {
    return file.replace(/\.json$/, `${DAMAGED}${this.now()}.json`);
  }

  /** Puts the newest recorded version in place of a damaged page, which is kept under another name. */
  private async recover(docPath: string, pageId: string, docId: string): Promise<LoadedPage | null> {
    for (const { id } of await this.history.list(pageId)) {
      const page = await this.history.read(pageId, id).catch(() => null);
      if (page?.folio.docId !== docId) continue;
      const file = this.locate(`${docPath}/pages/${pageId}.json`);
      // A copy, so the page is never gone, not even if the next step fails.
      await copyFile(file, this.asideName(file));
      const { rev } = await this.writePage(docPath, page);
      return { page, rev };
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
  private locate(path: string): string {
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

  private async readDocument(path: string): Promise<DocumentFile> {
    return JSON.parse(await readFile(join(this.locate(path), "document.json"), "utf8"));
  }

  private async modified(path: string): Promise<number> {
    try {
      const folder = join(this.locate(path), "pages");
      const times = await Promise.all((await readdir(folder)).map(async (name) => (await stat(join(folder, name))).mtimeMs));
      return Math.max(0, ...times);
    } catch {
      return 0;
    }
  }

  private async findAsset(docPath: string, fileId: string): Promise<string | undefined> {
    checkId(fileId);
    const names = await readdir(join(this.locate(docPath), "assets")).catch(() => []);
    return names.find((name) => name.startsWith(`${fileId}.`));
  }
}
