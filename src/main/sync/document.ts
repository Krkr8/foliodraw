import { readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { checkHead, parsePage } from "../../shared/checkPage";
import { mergePages, withLost } from "../../shared/mergePages";
import { covers, type Counts } from "../../shared/marks";
import type { PageFile } from "../../shared/types";
import { makeFolderIn } from "../vault/atomicWrite";
import { isId } from "../vault/ids";
import type { Vault } from "../vault/vault";
import { isAssetName, type DocumentCopy, type Listing } from "./copies";
import type { Details, SyncState } from "./state";
import { writeQuickly } from "./state";
import { digestOf, digestOfFile, each, type Storage } from "./storage";

const AT_ONCE = 8;
/** Notes are saved after this many files, so a long sync that's cut off goes on from there. */
const SAVE_EVERY = 100;
/** A file that changed this recently could change again without a new time. */
const SURE_AFTER_MS = 2000;

const pageIdOf = (name: string) => name.slice("pages/".length, -".json".length);
const isJsonId = (name: string) => name.endsWith(".json") && isId(name.slice(0, -".json".length));

export interface Place {
  /** Its real folder. */
  folder: string;
  /** Its path in the vault; null for one that isn't shown yet. */
  path: string | null;
}

/** What happened to a document's files. */
export interface Outcome {
  /** What isn't in the storage yet. */
  waiting: number;
  /** Vault paths that changed, for the window. */
  changed: string[];
  /** It has files the others didn't have. */
  hasNews: boolean;
  /** Something was changed here since `scan`, and is part of what was written now. */
  isChanged: boolean;
}

/** One document's files here and in the storage. */
export class DocumentFiles {
  private steps = 0;
  /** Pages here that can't be read. */
  private readonly unreadable = new Set<string>();
  private readonly changedHere = new Set<string>();

  constructor(
    private readonly vault: Vault,
    private readonly storage: Storage,
    private readonly state: SyncState,
    private readonly device: string,
    private readonly docId: string,
    private readonly details: Details,
  ) {}

  /** Finds out what changed in the document's folder since the last time. */
  async scan({ folder }: Place): Promise<boolean> {
    const { files } = this.details;
    const names = (inside: string, isRight: (name: string) => boolean) =>
      readdir(join(folder, inside)).then(
        (names) => names.filter(isRight).map((name) => `${inside}/${name}`),
        (error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
    const all = (await Promise.all([names("pages", isJsonId), names("lists", isJsonId), names("assets", isAssetName)])).flat();
    const there = new Set(all);
    let isChanged = false;
    for (const name of Object.keys(files)) if (!there.has(name)) delete files[name]; // it comes back from the storage
    await each(all, 32, async (name) => {
      const file = join(folder, name);
      const found = await stat(file).catch(() => null);
      if (!found) return void delete files[name];
      const known = files[name];
      if (known && known[0] === found.mtimeMs && known[1] === found.size) return;
      const digest = await this.look(name, file);
      if (digest === null) return void delete files[name];
      if (known?.[2] !== digest) {
        isChanged = true;
        this.changedHere.add(name);
      }
      files[name] = [Date.now() - found.mtimeMs > SURE_AFTER_MS ? found.mtimeMs : 0, found.size, digest];
    });
    return isChanged;
  }

  /** A file's digest; empty for one that isn't this document's, null for one that can't be read. */
  private async look(name: string, file: string): Promise<string | null> {
    if (name.startsWith("assets/")) return digestOfFile(file).catch(() => null);
    try {
      const text = await readFile(file, "utf8");
      const id = name.split("/")[1]!.slice(0, -".json".length);
      const isOurs = name.startsWith("pages/") ? this.isRight(parsePage(text), id) : isList(text, id, this.docId);
      return isOurs ? digestOf(text) : "";
    } catch {
      if (name.startsWith("pages/")) this.unreadable.add(pageIdOf(name));
      return null;
    }
  }

  private isRight({ folio }: PageFile, pageId: string): boolean {
    return folio.id === pageId && folio.docId === this.docId;
  }

  /** True if everything here is in one of these copies. */
  isKnownTo(copies: Iterable<Listing>): boolean {
    const known = new Set([...copies].flatMap(({ pages, lists }) => [...Object.values(pages), ...Object.values(lists)]));
    return Object.entries(this.details.files).every(([name, [, , digest]]) => !digest || name.startsWith("assets/") || known.has(digest));
  }

  /** Notes what other devices have. Their pages are taken over in `exchange`. */
  add(copies: ReadonlyMap<string, DocumentCopy>) {
    for (const [device, { pages, lists, assets, cleared }] of copies) {
      const before = this.details.theirs[device];
      const open = Object.keys(pages).filter((id) => !before || before.pages[id] !== pages[id] || before.open.includes(id));
      this.details.theirs[device] = { pages, lists, assets, open, ...(cleared && { cleared }) };
    }
  }

  /**
   * Lists and assets are uploaded by one device for all. If somebody took them
   * out since they were noted, whoever has them uploads them again.
   */
  noteCleared(cleared: Counts = {}) {
    if (covers(this.details.cleared ?? {}, cleared)) return;
    this.details.cleared = cleared;
    this.details.mine = { ...this.details.mine, lists: {}, assets: {} };
  }
  private isUpToDate = (copy: { cleared?: Counts }) => covers(copy.cleared ?? {}, this.details.cleared ?? {});

  /** For a document that's in the trash since long ago: notes that nothing of it is in the storage. `remove` makes that true, once the others can know. */
  async clear(cleared: Counts): Promise<boolean> {
    const { details, docId } = this;
    if (details.toRemove) return true;
    // After it lost its notes, this device's own earlier copy is like another one's.
    const uploads = [details.mine, ...(details.theirs[this.device] ? [details.theirs[this.device]!] : [])];
    const all = (inside: "pages" | "lists" | "assets") => [...new Set(uploads.flatMap((listing) => Object.keys(listing[inside])))];
    const own = all("pages").map((id) => `pages/${docId}/${id}/${this.device}.json`);
    const shared = [...all("lists").map((id) => `lists/${docId}/${id}.json`), ...all("assets").map((name) => `assets/${docId}/${name}`)];
    if (!own.length && !shared.length) return false;
    details.toRemove = [...own, ...shared];
    details.mine = { pages: {}, lists: {}, assets: {} };
    delete details.theirs[this.device];
    details.cleared = cleared;
    await this.state.saveDetails(docId, details);
    return true;
  }
  async remove() {
    await each(this.details.toRemove ?? [], AT_ONCE, (key) => this.storage.remove(key));
    delete this.details.toRemove;
    await this.state.removeBases(this.docId);
    await this.state.saveDetails(this.docId, this.details);
  }

  /** Takes over what's new in the storage, then uploads what's new here. */
  async exchange(place: Place): Promise<Outcome> {
    const outcome: Outcome = { waiting: 0, changed: [], hasNews: false, isChanged: false };
    try {
      const missing = await this.takeFiles(place, outcome);
      await this.takePages(place, missing, outcome);
      await this.upload(place, outcome);
      // What this device uploaded before it lost its notes is its own.
      const own = this.details.theirs[this.device];
      if (own && !own.open.length) {
        const here = (names: Record<string, string>, inside: string) => (this.isUpToDate(own) ? Object.fromEntries(Object.entries(names).filter(([name]) => this.details.files[`${inside}/${name}`])) : {});
        this.details.mine = { pages: { ...own.pages, ...this.details.mine.pages }, lists: { ...here(own.lists, "lists"), ...this.details.mine.lists }, assets: { ...here(own.assets, "assets"), ...this.details.mine.assets } };
        delete this.details.theirs[this.device];
      }
    } finally {
      await this.state.saveDetails(this.docId, this.details);
    }
    return outcome;
  }

  /** True if there's enough here to open the document. */
  hasPages(): boolean {
    return Object.entries(this.details.files).some(([name, [, , digest]]) => digest && !name.startsWith("assets/"));
  }

  private get copies(): Listing[] {
    return [this.details.mine, ...Object.values(this.details.theirs)];
  }

  private async step() {
    if (++this.steps % SAVE_EVERY === 0) await this.state.saveDetails(this.docId, this.details);
  }

  /** Images, PDFs and lists: they never change, so each is only fetched once. Returns the ids of those that aren't there yet. */
  private async takeFiles({ folder, path }: Place, outcome: Outcome): Promise<Set<string>> {
    const { files } = this.details;
    const wanted = new Map<string, string>();
    for (const { lists, assets } of this.copies) {
      for (const [id, digest] of Object.entries(lists)) wanted.set(`lists/${id}.json`, digest);
      for (const [name, digest] of Object.entries(assets)) wanted.set(`assets/${name}`, digest);
    }
    const missing = new Set<string>();
    await each(
      [...wanted].filter(([name]) => !files[name]),
      AT_ONCE,
      async ([name, digest]) => {
        const [inside, own] = name.split("/") as [string, string];
        await makeFolderIn(folder, inside);
        const temp = join(folder, inside, `.${randomUUID()}.tmp`);
        try {
          const key = `${inside}/${this.docId}/${own}`;
          const isThere = (await this.storage.fetch(key, temp)) && (await digestOfFile(temp)) === digest;
          if (isThere && inside === "lists" && !isList(await readFile(temp, "utf8"), own.slice(0, -".json".length), this.docId)) return void (this.state.damaged[key] = digest);
          if (!isThere) return void missing.add(own.split(".")[0]!);
          delete this.state.damaged[key];
          await rename(temp, join(folder, name));
        } finally {
          await rm(temp, { force: true });
        }
        files[name] = [0, 0, digest];
        if (path !== null) outcome.changed.push(`${path}/${name}`);
        await this.step();
      },
    );
    outcome.waiting += missing.size;
    return missing;
  }

  private async takePages(place: Place, missing: ReadonlySet<string>, outcome: Outcome): Promise<void> {
    const { files, theirs, mine } = this.details;
    /** Which devices' copies of each page have something new, or may have. */
    const sources = new Map<string, Set<string>>();
    const add = (pageId: string, device: string) => sources.set(pageId, (sources.get(pageId) ?? new Set()).add(device));
    for (const [device, { pages, open }] of Object.entries(theirs)) {
      for (const id of open) add(id, device);
      for (const id of Object.keys(pages)) if (!files[`pages/${id}.json`]) add(id, device);
    }
    for (const id of Object.keys(mine.pages)) if (!files[`pages/${id}.json`]) add(id, this.device);

    await each(sources, AT_ONCE, async ([pageId, devices]) => {
      const pages: PageFile[] = [];
      const done: string[] = [];
      for (const device of [...devices].sort()) {
        const digest = (device === this.device && !theirs[device] ? mine : theirs[device]!).pages[pageId]!;
        const key = `pages/${this.docId}/${pageId}/${device}.json`;
        if (files[`pages/${pageId}.json`]?.[2] !== digest && this.state.damaged[key] !== digest) {
          const bytes = await this.storage.read(key);
          const isOwn = device === this.device;
          if (!bytes || (digestOf(bytes) !== digest && !isOwn)) {
            if (!isOwn) outcome.waiting++; // it's still on its way, or already newer than the list that says so
            else {
              // Someone took it away, and nobody else could bring it.
              delete (theirs[device] ?? mine).pages[pageId];
              done.push(device);
            }
            continue;
          }
          const page = this.parse(bytes, pageId);
          if (!page) this.state.damaged[key] = digest;
          else if (usesAny(page, missing)) continue; // counted with the file
          else {
            pages.push(page);
            delete this.state.damaged[key];
          }
        }
        done.push(device);
      }
      if (pages.length && (await this.take(place, pageId, pages, outcome)) && place.path !== null) outcome.changed.push(`${place.path}/pages/${pageId}.json`);
      for (const device of done) if (theirs[device]) theirs[device].open = theirs[device].open.filter((id) => id !== pageId);
      await this.step();
    });
  }

  private parse(bytes: Uint8Array, pageId: string): PageFile | null {
    try {
      const page = parsePage(new TextDecoder().decode(bytes));
      return this.isRight(page, pageId) ? page : null;
    } catch {
      return null;
    }
  }

  /** Puts other devices' versions of a page together with the one here. Returns whether this one changed. */
  private async take(place: Place, pageId: string, theirs: readonly PageFile[], outcome: Outcome): Promise<boolean> {
    const name = `pages/${pageId}.json`;
    const { files, mine } = this.details;
    for (let tries = 0; tries < 5; tries++) {
      const here = await this.readHere(place, pageId);
      const isNews = !!here && here.rev !== files[name]?.[2];
      // Nothing was changed here since another device's version came in.
      const isClean = !isNews && !this.changedHere.has(name) && mine.pages[pageId] !== files[name]?.[2];
      const base = isClean ? null : await this.state.base(this.docId, pageId);
      let page = here?.page ?? null;
      const lost: ExcalidrawElement[] = [];
      let isReplaced = false;
      for (const other of theirs) {
        // Most of the time only one side changed. Then its file is taken as it is, and nobody has to upload it again.
        if (!page || (isClean && mergePages(other, page).page === other)) page = other;
        else {
          const merged = mergePages(page, other, base);
          lost.push(...merged.lost);
          isReplaced ||= merged.isReplaced;
          page = mergePages(other, page).page === other ? other : merged.page;
        }
      }
      if (!page || page === here?.page) return false;
      // Only this device knows what it was before. A safety net, not worth failing for.
      if (isReplaced && !lost.length) await this.vault.keepVersion(here!.page).catch(() => {});
      const digest = await this.write(place, page, here?.rev ?? "");
      if (digest === null) continue; // something was drawn in the meantime
      // From now on the file looks as if nothing had been changed.
      outcome.isChanged ||= isNews;
      if (lost.length) await this.vault.keepVersion(withLost(page, lost), true).catch(() => {}); // a safety net, not worth failing for
      await this.state.saveBase(this.docId, page);
      this.details.files[name] = [0, 0, digest];
      return true;
    }
    throw new Error("Another program keeps changing this file");
  }

  /** A page's file here; null if there's none that can be read. */
  private async readHere({ folder, path }: Place, pageId: string): Promise<{ page: PageFile; rev: string } | null> {
    try {
      const text = await readFile(join(folder, "pages", `${pageId}.json`), "utf8");
      return { page: parsePage(text), rev: digestOf(text) };
    } catch {
      // Perhaps its history has it. If not, the vault puts the damaged file aside when the page is written.
      return path !== null && this.unreadable.has(pageId) ? this.vault.readPage(path, pageId).catch(() => null) : null;
    }
  }

  /** Returns the digest, or null if the page here isn't what `rev` stands for any more. */
  private async write({ folder, path }: Place, page: PageFile, rev: string): Promise<string | null> {
    if (path !== null) {
      const result = await this.vault.writePage(path, page, rev);
      return "conflict" in result ? null : result.rev;
    }
    const text = JSON.stringify(page);
    await makeFolderIn(folder, "pages");
    await writeQuickly(join(folder, "pages", `${page.folio.id}.json`), text);
    return digestOf(text);
  }

  private async upload({ folder }: Place, outcome: Outcome): Promise<void> {
    const { files, mine, theirs } = this.details;
    const others = Object.values(theirs);
    const entries = Object.entries(files).filter(([, [, , digest]]) => digest);
    // What pages need goes first.
    await each(
      entries.filter(([name]) => !name.startsWith("pages/")),
      AT_ONCE,
      async ([name, [, , digest]]) => {
        const [inside, own] = name.split("/") as ["lists" | "assets", string];
        const id = inside === "lists" ? own.slice(0, -".json".length) : own;
        if (mine[inside][id]) return;
        if (!others.some((copy) => copy[inside][id] && this.isUpToDate(copy))) {
          await this.storage.write(`${inside}/${this.docId}/${own}`, { path: join(folder, name) });
          outcome.hasNews = true;
          await this.step();
        }
        mine[inside][id] = digest;
      },
    );
    await each(
      entries.filter(([name]) => name.startsWith("pages/")),
      AT_ONCE,
      async ([name, [, , digest]]) => {
        const id = pageIdOf(name);
        if (mine.pages[id] === digest || others.some(({ pages, open }) => pages[id] === digest && !open.includes(id))) return;
        const bytes = await readFile(join(folder, name));
        const page = this.parse(bytes, id);
        if (!page) return; // someone is writing it right now: next time
        await this.storage.write(`pages/${this.docId}/${id}/${this.device}.json`, bytes);
        mine.pages[id] = digestOf(bytes);
        outcome.hasNews = true;
        await this.state.addToBase(this.docId, page);
        await this.step();
      },
    );
  }
}

const usesAny = ({ elements, folio }: PageFile, files: ReadonlySet<string>) =>
  files.size > 0 && ((!!folio.pdf && files.has(folio.pdf.file)) || elements.some((element) => "fileId" in element && !!element.fileId && files.has(element.fileId)));

/** A list of an imported PDF's pages that belongs to this document. */
function isList(text: string, id: string, docId: string): boolean {
  try {
    const list = JSON.parse(text);
    return list.id === id && list.docId === docId && Array.isArray(list.pages) && list.pages.every((head: unknown) => isId(checkHead(head).id));
  } catch {
    return false;
  }
}
