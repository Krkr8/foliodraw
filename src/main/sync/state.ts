import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Counts } from "../../shared/marks";
import type { PageFile } from "../../shared/types";
import { writeAtomic } from "../vault/atomicWrite";
import { NO_LISTING, type Info, type Listing } from "./copies";
import { digestOf } from "./storage";

/** What this device knows about a document. */
export interface Summary {
  info: Info;
  /** Where it is in the vault; null if it's in the trash, or not here yet. */
  at: string | null;
  /** The changes that are really in the document here. `info` can know of more that are still on their way. */
  here?: Counts;
  /** The digest of the copy this device uploaded. */
  mine?: string;
  /** The digest of `info` in that copy. */
  sent?: string;
  /** The digest of the copy of each other device that's in here. */
  theirs: Record<string, string>;
  /** Something of it isn't in the storage yet, or couldn't be taken over. */
  isOpen?: boolean;
  /** Since when it's in the trash, as far as this device knows. */
  trashedAt?: number;
  /** It was there for so long that none of its files that this device uploaded are in the storage any more. */
  isCleared?: true;
}

/** `[time, size, digest]`. A time of 0 means: look again. */
export type Known = [number, number, string];

interface Theirs extends Listing {
  /** Pages that aren't in here yet. */
  open: string[];
  cleared?: Counts;
}

/** The rest of it, only read when it's needed. */
export interface Details {
  /** Everything in the document's folder, by its name there. */
  files: Record<string, Known>;
  mine: Listing;
  theirs: Record<string, Theirs>;
  /** What was taken out of the storage before `mine` was noted. */
  cleared?: Counts;
  /** What still has to be taken out, by key. */
  toRemove?: string[];
}

interface Saved {
  format: 1;
  device: string;
  /** Everything there was at the first time is in here, this device's own earlier copies too. */
  isComplete?: true;
  /** The digest of this device's file in the storage. */
  uploaded?: string;
  /** What the other devices' files said. */
  devices: Record<string, { version: string; documents: Record<string, string> }>;
  documents: Record<string, Summary>;
  /** What can't be used, by key, with its digest. */
  damaged: Record<string, string>;
}

const json = async (file: string) => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null; // not there yet, or damaged: it can be found out again
  }
};

/** Without waiting for the disk: whatever is lost with the power can be found out again. */
export async function writeQuickly(file: string, content: string | Uint8Array): Promise<void> {
  const temp = join(dirname(file), `.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`);
  try {
    await writeFile(temp, content);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** What sync has to remember, in `.foliodraw/sync`. */
export class SyncState {
  private saved: Saved;
  private lastSaved = "";
  /** The digests of the details on disk. */
  private readonly detailsSaved = new Map<string, string>();

  constructor(
    private readonly dir: string,
    private readonly device: string,
  ) {
    this.saved = { format: 1, device, devices: {}, documents: {}, damaged: {} };
  }

  async load(): Promise<void> {
    await mkdir(join(this.dir, "documents"), { recursive: true });
    const saved: Saved | null = await json(join(this.dir, "state.json"));
    // A vault that was copied to another computer has the first one's notes.
    if (saved?.format !== 1 || saved.device !== this.device) return;
    this.saved = saved;
  }

  /** This is the first time, or the notes were gone, and it hasn't been through everything since. */
  get isNew() {
    return !this.saved.isComplete;
  }
  complete() {
    this.saved.isComplete = true;
  }

  get devices() {
    return this.saved.devices;
  }
  get documents() {
    return this.saved.documents;
  }
  get damaged() {
    return this.saved.damaged;
  }
  get uploaded() {
    return this.saved.uploaded;
  }
  set uploaded(digest: string | undefined) {
    this.saved.uploaded = digest;
  }

  async save(): Promise<void> {
    const text = JSON.stringify(this.saved);
    if (text === this.lastSaved) return;
    await writeAtomic(join(this.dir, "state.json"), text);
    this.lastSaved = text;
  }

  /** null if nothing was noted. */
  async details(docId: string): Promise<Details | null> {
    const details = await json(join(this.dir, "documents", `${docId}.json`));
    if (details) this.detailsSaved.set(docId, digestOf(JSON.stringify(details)));
    return details;
  }

  async saveDetails(docId: string, details: Details): Promise<void> {
    const text = JSON.stringify(details);
    if (this.detailsSaved.get(docId) === digestOf(text)) return;
    await writeQuickly(join(this.dir, "documents", `${docId}.json`), text);
    this.detailsSaved.set(docId, digestOf(text));
  }

  /** The page as it was when something last came in from another device, with only what `mergePages` needs to tell who changed what. */
  base(docId: string, pageId: string): Promise<PageFile | null> {
    return json(this.baseFile(docId, pageId));
  }

  async saveBase(docId: string, page: PageFile): Promise<void> {
    if (!page.elements.length) return;
    const elements = page.elements.map(({ id, version, versionNonce, isDeleted }) => ({ id, version, versionNonce, isDeleted }));
    const text = JSON.stringify({ elements, marks: page.marks });
    const file = this.baseFile(docId, page.folio.id);
    await writeQuickly(file, text).catch(async () => {
      await mkdir(dirname(file), { recursive: true });
      await writeQuickly(file, text);
    });
  }

  /** Notes shapes that nobody else had until now. Later changes to them aren't known to the others until something comes back from them. */
  async addToBase(docId: string, page: PageFile): Promise<void> {
    const base = await this.base(docId, page.folio.id);
    if (!base) return this.saveBase(docId, page);
    const known = new Set(base.elements.map(({ id }) => id));
    const added = page.elements.filter(({ id }) => !known.has(id));
    if (!added.length) return;
    const shapes = { ...base.marks?.shapes, ...Object.fromEntries(added.flatMap(({ id }) => (page.marks?.shapes?.[id] ? [[id, page.marks.shapes[id]]] : []))) };
    await this.saveBase(docId, { ...page, elements: [...base.elements, ...added], marks: { ...base.marks, shapes } });
  }

  async removeBases(docId: string): Promise<void> {
    await rm(join(this.dir, "base", docId), { recursive: true, force: true });
  }

  private baseFile(docId: string, pageId: string) {
    return join(this.dir, "base", docId, `${pageId}.json`);
  }
}

export const noDetails = (): Details => ({ files: {}, mine: structuredClone(NO_LISTING), theirs: {} });
