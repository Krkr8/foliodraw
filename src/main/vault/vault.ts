import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Asset, DocumentFile, OpenDocument, PageFile, TreeNode } from "../../shared/types";
import { renameWithRetry, writeAtomic } from "./atomicWrite";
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
};

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const isDocument = (path: string) => path.endsWith(DOCUMENT_ENDING);
const displayName = (path: string) => (isDocument(path) ? basename(path, DOCUMENT_ENDING) : basename(path));
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const inside = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

const digest = (text: string) => createHash("sha256").update(text).digest("base64");

function checkId(id: string): string {
  if (!/^[\w-]{1,128}$/.test(id)) throw new Error("That isn't a valid id");
  return id;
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

  constructor(
    readonly root: string,
    private readonly deviceId: string,
  ) {}

  async tree(folder = ""): Promise<TreeNode[]> {
    const entries = await readdir(this.locateFolder(folder), { withFileTypes: true });
    const nodes = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map(async (entry): Promise<TreeNode> => {
          const path = inside(folder, entry.name);
          if (!isDocument(path)) return { type: "folder", name: entry.name, path, children: await this.tree(path) };
          const [id, modified] = await Promise.all([this.readDocument(path).then((file) => file.id, () => ""), this.modified(path)]);
          return { type: "document", name: displayName(path), path, id, modified };
        }),
    );
    return nodes.sort((a, b) => (a.type === b.type ? naturalOrder.compare(a.name, b.name) : a.type === "folder" ? -1 : 1));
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

  async open(path: string): Promise<OpenDocument> {
    const folder = join(this.locate(path), "pages");
    const document = await this.readDocument(path);
    const files = (await readdir(folder)).filter((name) => /^[\w-]+\.json$/.test(name));
    const pages = await Promise.all(files.map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8")) as PageFile));
    return { path, document, pages: pages.filter((page) => !page.folio.deleted.v).sort(byPosition) };
  }

  async writePage(docPath: string, page: PageFile): Promise<void> {
    const path = `${docPath}/pages/${checkId(page.folio.id)}.json`;
    const text = JSON.stringify(page);
    this.written.set(path, digest(text));
    await writeAtomic(this.locate(path), text);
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

  /** The real place of a path, which must be inside the vault and not hidden. */
  private locate(path: string): string {
    const parts = path.split("/");
    if (parts.some((part) => !part || part.startsWith(".") || /[\\:]/.test(part))) throw new Error("That isn't in the vault");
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
