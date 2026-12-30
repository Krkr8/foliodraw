import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkHead, DamagedPage } from "../../shared/checkPage";
import type { PageFile, PageHead } from "../../shared/types";
import { writeAtomic } from "./atomicWrite";
import { isId } from "./ids";

const FOLDER = "lists";

/** `<name>.folio/lists/<id>.json` */
interface ListFile {
  format: 1;
  id: string;
  docId: string;
  pages: PageHead[];
}

export const emptyPage = (folio: PageHead): PageFile => ({
  type: "excalidraw",
  version: 2,
  source: "foliodraw",
  folio,
  elements: [],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
});

function parse(text: string, id: string): ListFile {
  let list: Partial<ListFile> | null;
  try {
    list = JSON.parse(text);
  } catch {
    throw new DamagedPage("Not a complete file");
  }
  if (typeof list?.docId !== "string" || !Array.isArray(list.pages)) throw new DamagedPage("Not a list of pages");
  // A sync program's second copy still says the first one's id.
  if (list.id !== id) return { format: 1, id, docId: "", pages: [] };
  return { ...(list as ListFile), pages: list.pages.map(checkHead).filter((head) => head.docId === list.docId) };
}

/**
 * The pages of imported PDFs that nobody has changed yet. All pages of one
 * import are in one file that never changes: a thousand small files would take
 * several seconds to write on Windows, and longer to sync. A page that changes
 * gets a file of its own in `pages`, which counts instead.
 */
export class PageLists {
  /** By id. They never change, and copies have the same id and the same pages. */
  private readonly known = new Map<string, ListFile>();

  /** Adds a list to a document's folder. Returns its file's name there and what's in it. */
  async write(document: string, docId: string, pages: PageHead[]): Promise<{ name: string; text: string }> {
    const list: ListFile = { format: 1, id: randomUUID(), docId, pages };
    await mkdir(join(document, FOLDER), { recursive: true });
    const name = `${FOLDER}/${list.id}.json`;
    const text = JSON.stringify(list);
    await writeAtomic(join(document, name), text);
    this.known.set(list.id, list);
    return { name, text };
  }

  /** The pages of all lists in a document's folder, whether or not they have files of their own by now. */
  async read(document: string, docId: string): Promise<{ pages: Map<string, PageHead>; names: string[]; unreadable: string[] }> {
    const names = await readdir(join(document, FOLDER)).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const pages = new Map<string, PageHead>();
    const found: string[] = [];
    const unreadable: string[] = [];
    for (const name of names.sort()) {
      const id = name.slice(0, -".json".length);
      if (!name.endsWith(".json") || !isId(id)) continue;
      const file = join(document, FOLDER, name);
      try {
        // Another program may be in the middle of writing it.
        const list: ListFile = this.known.get(id) ?? (await this.load(file, id).catch(() => wait(300).then(() => this.load(file, id))));
        if (list.docId !== docId) continue;
        found.push(`${FOLDER}/${name}`);
        for (const page of list.pages) pages.set(page.id, page);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable.push(id);
      }
    }
    return { pages, names: found, unreadable };
  }

  private async load(file: string, id: string): Promise<ListFile> {
    const list = parse(await readFile(file, "utf8"), id);
    this.known.set(id, list);
    return list;
  }
}
