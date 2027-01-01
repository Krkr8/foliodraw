import { mkdir, readFile, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { DocumentFile } from "../../shared/types";
import { joinCounts } from "../../shared/marks";
import type { SyncStatus } from "../../shared/sync";
import { deviceNumber } from "../settings";
import { nameKey } from "../vault/names";
import { renameWithRetry, writeAtomic } from "../vault/atomicWrite";
import { OWN_FOLDER, UNFINISHED, type Vault } from "../vault/vault";
import { mergeInfo, readCopy, readDevice, withoutBlindDeletion, type DeviceFile, type DocumentCopy, type Info, type Listing, type Place as DocumentPlace } from "./copies";
import { DocumentFiles, type Place } from "./document";
import { isSamePlace, parentOf, pathFor, placeOf, separate } from "./places";
import { noDetails, SyncState, type Details, type Summary } from "./state";
import { digestOf, each, explain, StorageProblem, type Storage } from "./storage";

const DOCUMENTS_AT_ONCE = 4;
/** After this long, everything is looked at again, in case the system didn't say that something changed. */
const LOOK_AGAIN_MS = 10 * 60_000;
/** The files of a deleted document leave the storage after this long. If it comes back later, whoever has it uploads it again. */
const TRASHED_MS = 90 * 24 * 60 * 60_000;
/** A file that isn't there after this long doesn't come by itself. */
const MISSING_MS = 10 * 60_000;
/** And after this long, its computer most likely broke before it was done. Nobody has to hear of that forever; it's only looked for now and then. */
const GONE_MS = 24 * 60 * 60_000;

export interface SyncOptions {
  /** Paths in the vault that sync changed. */
  changed?: (paths: string[]) => void;
  /** Sync renamed or moved a document. */
  moved?: (from: string, to: string) => void;
  /** A document that another device deleted is about to go to the trash. What's saved in it until this ends still counts. */
  beforeTrash?: (path: string) => Promise<void>;
  trashed?: (path: string) => void;
  onStatus?: (status: SyncStatus) => void;
  /** Another computer, or this one before its backup was put back, goes on with the same id. Nothing is done any more: it needs a new one. */
  copied?: () => void;
  now?: () => number;
}

export interface Timing {
  /** Local changes go up this long after the last one, */
  quietMs?: number;
  /** but don't wait longer than this. */
  latestMs?: number;
  /** How often to look for others' changes. */
  everyMs?: number;
}

export interface Sync {
  readonly status: SyncStatus;
  /** Syncs everything now. Doesn't throw: `status` says how it went. */
  now(): Promise<void>;
  /** From now on syncs by itself. */
  start(timing?: Timing): void;
  /** Something in the vault changed. */
  touched(paths: readonly string[]): void;
  /** Ends when nothing is being written any more. */
  stop(): Promise<void>;
}

export const createSync = (vault: Vault, storage: Storage, deviceId: string, options: SyncOptions = {}): Sync => new Engine(vault, storage, deviceId, options);

/** The ids of the documents in a storage, without the deleted ones. */
export async function knownDocuments(storage: Storage): Promise<Set<string>> {
  const infos = new Map<string, Info>();
  for (const { id: device } of await storage.devices()) {
    const bytes = await storage.read(`devices/${device}.json`);
    const file = bytes && readDevice(bytes, device);
    await each(Object.keys(file?.documents ?? {}), 16, async (id) => {
      const bytes = await storage.read(`documents/${id}/${device}.json`);
      const copy = bytes && readCopy(bytes, id);
      const known = infos.get(id);
      if (copy) infos.set(id, known ? mergeInfo(known, copy) : copy);
    });
  }
  return new Set([...infos].flatMap(([id, { trashed }]) => (trashed.v ? [] : [id])));
}

/** How soon to look after the storage changed. A device writes several files at once. */
const STORAGE_QUIET_MS = 1000;

/**
 * Failures of the storage are told apart from those of the vault: with the
 * first kind there's no use going on. `use` hears of everything but the look
 * whether something is new, and can stop it by throwing.
 */
const watched = (storage: Storage, use: () => void): Storage => {
  const tell = <Args extends unknown[], T>(action: (...args: Args) => Promise<T>, isLook = false) => async (...args: Args) => {
    if (!isLook) use();
    try {
      return await action(...args);
    } catch (error) {
      throw error instanceof StorageProblem ? error : new StorageProblem(explain(error, "the folder for syncing"), { cause: error });
    }
  };
  return {
    devices: tell(() => storage.devices(), true),
    read: tell((key) => storage.read(key)),
    fetch: tell((key, path) => storage.fetch(key, path)),
    write: tell((key, content) => storage.write(key, content)),
    remove: tell((key) => storage.remove(key)),
  };
};

/** The file this device wrote isn't the one that's there. */
class SharedId extends Error {}

/** A document while it's being synced. */
interface Work {
  id: string;
  summary: Summary;
  details: Details;
  files: DocumentFiles;
  copies: Map<string, DocumentCopy>;
  /** The digests of those copies. They are only noted once it's noted what's in them. */
  digests: Record<string, string>;
  /** Those devices whose copy is another one than they said. */
  untold: Set<string>;
}

class Engine implements Sync {
  status: SyncStatus = { state: "off", waiting: 0, damaged: 0 };
  private readonly storage: Storage;
  private readonly state: SyncState;
  private readonly number: string;
  private isLoaded = false;
  private isStopped = false;
  private running: Promise<void> = Promise.resolve();
  /** Asked for, but not started yet. */
  private next: Promise<void> | null = null;

  /** Documents to look at, by path; and whether to look at all. */
  private touchedPaths = new Set<string>();
  private lookedAt = 0;
  private timing: Required<Timing> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private due = 0;
  private firstTouch = 0;
  private failures = 0;
  private stopWatching = () => {};

  constructor(
    private readonly vault: Vault,
    private readonly real: Storage,
    private readonly device: string,
    private readonly options: SyncOptions,
  ) {
    this.storage = watched(real, () => {
      if (this.isStopped) throw new StorageProblem("Sync was turned off.");
      this.tell({ state: "syncing", problem: undefined });
    });
    this.number = `${deviceNumber(device)}`;
    this.state = new SyncState(join(vault.root, OWN_FOLDER, "sync"), device);
  }

  now(): Promise<void> {
    this.lookedAt = 0;
    return this.run();
  }

  private run(): Promise<void> {
    this.next ??= this.running.then(() => {
      this.next = null;
      this.running = this.round();
      return this.running;
    });
    return this.next;
  }

  start({ quietMs = 5000, latestMs = 30_000, everyMs = 60_000 }: Timing = {}) {
    this.timing = { quietMs, latestMs, everyMs };
    this.stopWatching = this.real.watch?.(() => this.within(Math.min(quietMs, STORAGE_QUIET_MS))) ?? this.stopWatching;
    this.tell({ state: "syncing" });
    this.within(0);
  }

  touched(paths: readonly string[]) {
    for (const path of paths) this.touchedPaths.add(path);
    if (!this.timing) return;
    this.firstTouch ||= Date.now();
    this.within(Math.max(0, Math.min(this.timing.quietMs, this.firstTouch + this.timing.latestMs - Date.now())), true);
  }

  async stop() {
    this.isStopped = true;
    this.stopWatching();
    clearTimeout(this.timer);
    this.real.close?.();
    await this.next?.catch(() => {});
    await this.running.catch(() => {});
    this.tell({ state: "off", problem: undefined });
  }

  /** Runs in this time, or sooner if it's already due. With `later`, that's put off. */
  private within(ms: number, later = false) {
    if (!this.timing || this.isStopped) return;
    const due = Date.now() + ms;
    if (this.timer && !later && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.firstTouch = 0;
      void this.run().then(() => this.within(Math.min(this.timing!.everyMs * 2 ** Math.min(this.failures, 4), 15 * 60_000)));
    }, ms);
  }

  private tell(changes: Partial<SyncStatus>) {
    const status = { ...this.status, ...changes };
    if (status.state !== "syncing" && !changes.needsSignIn) delete status.needsSignIn;
    if (JSON.stringify(status) === JSON.stringify(this.status)) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  private async round(): Promise<void> {
    if (this.isStopped) return;
    const paths = this.touchedPaths;
    const isAll = Date.now() - this.lookedAt > LOOK_AGAIN_MS;
    this.touchedPaths = new Set();
    try {
      if (!this.isLoaded) await this.state.load();
      this.isLoaded = true;
      await new Round(this.vault, this.storage, this.state, this.device, this.number, this.options, (changes) => this.tell(changes)).run(isAll ? null : paths, (path) => void this.touchedPaths.add(path));
      if (isAll) this.lookedAt = Date.now();
      this.failures = 0;
    } catch (error) {
      if (error instanceof SharedId) {
        this.isStopped = true;
        this.options.copied?.(); // it waits for this to end
        return;
      }
      // Nothing was lost: what's noted says what's still to do.
      for (const path of paths) this.touchedPaths.add(path);
      if (isAll) this.lookedAt = 0;
      this.failures++;
      await this.state.save().catch(() => {});
      this.tell({ state: "problem", problem: error instanceof StorageProblem ? error.message : explain(error, "your vault"), ...(error instanceof StorageProblem && error.needsSignIn && { needsSignIn: true }) });
    }
  }
}

/** One look at everything that may have changed, here and in the storage. */
class Round {
  private readonly work = new Map<string, Work>();
  private readonly changed: string[] = [];
  /** Keys of what should be in the storage and isn't there. */
  private readonly missing = new Set<string>();
  private isAll = false;
  private problem: string | undefined;
  private ignoresCapitals = false;
  /** Documents that can't be read right now. They are left alone. */
  private readonly unreadable = new Set<string>();
  /** What other devices look for in vain, by document. */
  private readonly wanted = new Map<string, string[]>();

  constructor(
    private readonly vault: Vault,
    private readonly storage: Storage,
    private readonly state: SyncState,
    private readonly device: string,
    private readonly number: string,
    private readonly options: SyncOptions,
    private readonly tell: (changes: Partial<SyncStatus>) => void,
  ) {}

  /** Looks at these paths in the vault, or at all of it for null. `again` hears of what couldn't be finished. */
  async run(paths: ReadonlySet<string> | null, again: (path: string) => void): Promise<void> {
    try {
      await this.sync(paths, again);
    } finally {
      // Also what was done before something went wrong.
      if (this.changed.length) this.options.changed?.([...new Set(this.changed)]);
    }
  }

  private async sync(paths: ReadonlySet<string> | null, again: (path: string) => void): Promise<void> {
    const devices = await this.storage.devices();
    const own = devices.find(({ id }) => id === this.device);
    if (own && !(await this.state.isOwn(own.version, () => this.storage.read(`devices/${this.device}.json`)))) throw new SharedId();
    if (this.state.uploaded && !own) throw new StorageProblem("What this computer had synced isn't there any more. Turn sync off and on again to start over.");
    const { documents } = this.state;
    this.isAll = !paths;
    this.ignoresCapitals = await this.vault.ignoresCapitals();
    this.noteTrashed();
    const isQuiet =
      paths?.size === 0 && !this.state.isNew && devices.every(({ id, version }) => id === this.device || this.state.devices[id]?.version === version) && !Object.values(documents).some(({ isOpen }) => isOpen) && !this.news().length && !this.toDo().length && this.isUploaded();
    if (isQuiet) return this.tell({ state: "done", problem: undefined, waiting: 0 });

    if (!paths || paths.size) await this.lookHere(paths, again);
    // The counts have to be on disk before anyone else sees them.
    await this.state.save();
    await this.lookThere(devices);
    this.settleNames();
    for (const { id } of this.toDo()) await this.open(id);
    for (const id of this.unreadable) this.work.delete(id);
    for (const work of this.work.values()) await this.alone(work, again, () => this.takeBack(work));
    await this.exchange(again);
    await this.putAway(again);
    const old = await this.clearOld();
    await this.state.save();
    await this.uploadCopies();
    for (const { files, summary } of old) {
      await files.remove();
      summary.isCleared = true;
    }
    const waiting = this.noteMissing();
    if (!waiting && !this.problem) this.state.complete();
    await this.state.save();
    const damaged = Object.keys(this.state.damaged).length;
    if (this.problem) this.tell({ state: "problem", problem: this.problem, waiting, damaged });
    else this.tell({ state: "done", waiting, damaged });
  }

  private missingFor = (key: string) => this.now() - (this.state.missing[key] ?? this.now());
  private isGone = (key: string) => this.missingFor(key) > GONE_MS;
  /** Notes since when each file is missing, and returns how many are still expected. */
  private noteMissing(): number {
    const before = Object.keys(this.state.missing).filter((key) => this.missing.has(key) || (!this.isAll && this.isGone(key)));
    this.state.missing = Object.fromEntries([...before, ...this.missing].sort().map((key) => [key, this.now() - this.missingFor(key)]));
    return [...this.missing].filter((key) => !this.isGone(key)).length;
  }

  /** If something about one document doesn't work, the others go on. The next time it's tried again. */
  private async alone({ summary }: Work, again: (path: string) => void, action: () => Promise<unknown>): Promise<boolean> {
    try {
      await action();
      return true;
    } catch (error) {
      if (error instanceof StorageProblem) throw error;
      summary.isOpen = true;
      if (summary.at !== null) again(summary.at);
      // Most likely it was renamed or deleted just now.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.problem = explain(error, "your vault");
      return false;
    }
  }

  private deviceFile(): string {
    const mine = Object.entries(this.state.documents).flatMap(([id, { mine }]) => (mine ? [[id, mine] as const] : []));
    return JSON.stringify({ format: 1, id: this.device, documents: Object.fromEntries(mine) } satisfies DeviceFile);
  }
  private isUploaded = () => this.state.uploaded === digestOf(this.deviceFile());

  /** Starts working on a document. */
  private async open(id: string): Promise<Work> {
    const known = this.work.get(id);
    if (known) return known;
    const summary = this.state.documents[id]!;
    const details = await this.state.details(id);
    const work: Work = { id, summary, details: details ?? noDetails(), copies: new Map(), digests: {}, untold: new Set(), files: null! };
    work.files = new DocumentFiles(this.vault, this.storage, this.state, this.device, id, work.details);
    this.work.set(id, work);
    if (!details && (summary.mine || Object.keys(summary.theirs).length)) await this.recall(work);
    return work;
  }

  /** The notes about one document are gone: everything in the storage is news again, this device's own copy too. */
  private async recall({ id, copies, summary }: Work) {
    summary.theirs = {};
    summary.isOpen = true;
    if (!summary.mine) return;
    const bytes = await this.storage.read(`documents/${id}/${this.device}.json`);
    const copy = bytes && readCopy(bytes, id);
    if (copy) copies.set(this.device, copy);
  }

  /** Finds out what changed in the vault. */
  private async lookHere(paths: ReadonlySet<string> | null, again: (path: string) => void): Promise<void> {
    const { documents } = this.state;
    let { paths: found, unreadable } = await this.vault.documents();
    const isGone = () => Object.entries(documents).some(([id, { at }]) => at !== null && !found.has(id));
    // Something may be renaming them right now.
    if (isGone()) ({ paths: found, unreadable } = await wait(50).then(() => this.vault.documents()));
    const touched = paths && new Set([...paths].map((path) => /^.*?\.folio(?=\/|$)/.exec(path)?.[0] ?? path));

    for (const [id, all] of found) {
      let [path] = all as [string, ...string[]];
      if (all.length > 1) {
        // Copied outside FolioDraw. Opening the newer one gives it an id of its own.
        for (const copy of all) await this.vault.open(copy).catch(() => {});
        const now = await this.vault.documents();
        for (const [other, paths] of now.paths) if (!found.has(other)) found.set(other, paths);
        path = now.paths.get(id)?.[0] ?? path;
      }
      const known = documents[id];
      if (known && known.at === path && touched && !touched.has(path)) continue;
      const document = await this.readDocument(path);
      if (!document) continue;
      const summary = (documents[id] ??= this.newSummary(document, path));
      const work = await this.open(id);
      const isNew = summary.at === null && !known;
      this.notePlace(summary, path);
      let isChanged = false;
      if (!(await this.alone(work, again, async () => void (isChanged = await work.files.scan({ folder: this.vault.locate(path), path }))))) {
        this.unreadable.add(id);
        continue;
      }
      const { info } = summary;
      const merged = info.notebook && document.notebook ? mergeInfo(info, { ...info, notebook: document.notebook }).notebook : info.notebook;
      const isOtherNotebook = JSON.stringify(merged) !== JSON.stringify(info.notebook);
      summary.info = { ...info, ...(merged && { notebook: merged }) };
      if (known && !isNew && (isChanged || isOtherNotebook)) this.countChange(summary);
    }

    for (const [id, summary] of Object.entries(documents)) {
      if (summary.at === null || found.has(id)) continue;
      // If a folder can't be read, only what's surely in the trash was deleted.
      if (unreadable.length && !(await this.vault.inTrash(id))) continue;
      const { info } = summary;
      summary.at = null;
      const own = { [this.number]: info.changes[this.number] ?? 0 };
      summary.info = withoutBlindDeletion({ ...info, trashed: { v: true, n: info.trashed.n + 1, d: this.device }, seen: joinCounts(joinCounts(info.seen, summary.here), own) });
      await this.open(id);
    }
  }

  private async readDocument(path: string): Promise<DocumentFile | null> {
    return readFile(join(this.vault.locate(path), "document.json"), "utf8").then(JSON.parse, () => null);
  }

  private newSummary({ kind, createdAt, notebook }: DocumentFile, path: string): Summary {
    const info: Info = {
      kind,
      createdAt,
      ...(notebook && { notebook }),
      place: { v: placeOf(path), n: 1, d: this.device },
      trashed: { v: false, n: 0, d: "" },
      changes: {},
      seen: {},
    };
    return { info, at: null, theirs: {} };
  }

  /** On Windows, a folder has the capitals with which it was made here. Other devices may write it in another way. */
  private isAt(path: string, wanted: DocumentPlace): boolean {
    const place = placeOf(path);
    return isSamePlace(place, wanted) || (this.ignoresCapitals && place.name === wanted.name && nameKey(place.folder) === nameKey(wanted.folder));
  }

  /** Someone renamed or moved it here, or took it out of the trash. */
  private notePlace(summary: Summary, path: string) {
    const { info } = summary;
    if (summary.at === path) return;
    const place = placeOf(path);
    const isMoved = summary.at === null ? !this.isAt(path, info.place.v) : !isSamePlace(place, placeOf(summary.at));
    summary.info = {
      ...info,
      ...(isMoved && { place: { v: place, n: info.place.n + 1, d: this.device } }),
      ...(info.trashed.v && { trashed: { v: false, n: info.trashed.n + 1, d: this.device } }),
    };
    summary.at = path;
  }

  private countChange(summary: Summary) {
    const { changes } = summary.info;
    summary.info = withoutBlindDeletion({ ...summary.info, changes: { ...changes, [this.number]: (changes[this.number] ?? 0) + 1 } });
  }

  /** Copies that other devices say they have and that aren't in here yet. */
  private news() {
    const { documents, devices, damaged } = this.state;
    return Object.entries(devices).flatMap(([device, { documents: theirs }]) =>
      Object.entries(theirs).flatMap(([id, digest]) => (documents[id]?.theirs[device] === digest || damaged[`documents/${id}/${device}.json`] === digest || (!this.isAll && this.isGone(`documents/${id}/${device}.json`)) ? [] : [{ device, id, digest }])),
    );
  }

  /** Reads the other devices' copies of documents that changed. */
  private async lookThere(devices: { id: string; version: string }[]): Promise<void> {
    const { documents } = this.state;
    const others = devices.filter(({ id }) => id !== this.device);
    // Notes are gone, and so are perhaps documents that only this device had uploaded.
    const isSelfNews = this.state.isNew && devices.length > others.length;
    await each(isSelfNews ? devices : others, 8, async ({ id, version }) => {
      if (this.state.devices[id]?.version === version && id !== this.device) return;
      const bytes = await this.storage.read(`devices/${id}.json`);
      const file = bytes && readDevice(bytes, id);
      if (!file) return void this.missing.add(`devices/${id}.json`);
      this.state.devices[id] = { version, documents: file.documents };
    });
    const news = this.news();
    delete this.state.devices[this.device];
    const copies = new Map<string, Map<string, { copy: DocumentCopy; digest: string; isUntold: boolean }>>();
    await each(news, 8, async ({ device, id, digest }) => {
      const key = `documents/${id}/${device}.json`;
      const bytes = await this.storage.read(key);
      const there = bytes ? digestOf(bytes) : "";
      if (there !== digest && device !== this.device) this.missing.add(key);
      // It can also be newer than the list that names it. What it says is right in any case, though perhaps not the latest.
      if (!bytes || (there !== digest && documents[id]?.theirs[device] === there)) return;
      const copy = readCopy(bytes, id);
      if (!copy) return void (there === digest && (this.state.damaged[key] = digest));
      delete this.state.damaged[key];
      if (!copies.has(id)) copies.set(id, new Map());
      copies.get(id)!.set(device, { copy, digest: there, isUntold: there !== digest });
    });
    for (const [id, theirs] of [...copies].sort(([p], [q]) => (p < q ? -1 : 1))) {
      const first = [...theirs.values()][0]!.copy;
      const { kind, createdAt, notebook, place, trashed, changes, seen, cleared } = first;
      documents[id] ??= { info: { kind, createdAt, ...(notebook && { notebook }), place, trashed, changes, seen, ...(cleared && { cleared }) }, at: null, theirs: {} };
      const work = await this.open(id);
      for (const [device, { copy, digest, isUntold }] of theirs) {
        if (isUntold) work.untold.add(device);
        work.copies.set(device, copy);
        if (device !== this.device) work.digests[device] = digest;
        if (copy.missing) this.wanted.set(id, [...(this.wanted.get(id) ?? []), ...copy.missing]);
      }
    }
    for (const work of this.work.values()) {
      const { summary, copies, files, untold } = work;
      const isUnnoted = (this.state.isNew || !summary.mine) && summary.at !== null;
      for (const device of [...copies.keys()].sort()) summary.info = mergeInfo(summary.info, copies.get(device)!);
      // Deleted by the others, and here from before it was synced: perhaps with something they never saw.
      if (isUnnoted && summary.info.trashed.v && !files.isKnownTo(copies.values())) this.countChange(summary);
      files.add(copies, untold);
    }
  }

  private settleNames() {
    const there = Object.entries(this.state.documents).filter(([, { info }]) => !info.trashed.v);
    for (const [id, place] of separate(there.map(([id, { info }]) => ({ id, createdAt: info.createdAt, place: info.place })))) {
      const summary = this.state.documents[id]!;
      summary.info = { ...summary.info, place };
    }
  }

  /** Documents that need something, whether or not they changed just now. */
  private toDo() {
    return Object.entries(this.state.documents).flatMap(([id, summary]) => {
      const { info, at, mine, isOpen } = summary;
      const isInPlace = info.trashed.v ? at === null : at !== null && this.isAt(at, info.place.v);
      const isGone = this.isAll && Object.keys(this.state.missing).some((key) => key.split("/")[1] === id);
      return isOpen || isGone || !isInPlace || !mine || this.isOld(summary) || this.copyChanged(id, summary) ? [{ id }] : [];
    });
  }

  private now = () => this.options.now?.() ?? Date.now();
  private isOld = ({ trashedAt = Infinity, isCleared }: Summary) => !isCleared && this.now() - trashedAt > TRASHED_MS;

  private noteTrashed() {
    for (const summary of Object.values(this.state.documents)) {
      if (summary.info.trashed.v && summary.at === null) summary.trashedAt = Math.min(summary.trashedAt ?? Infinity, this.now());
      else {
        delete summary.trashedAt;
        delete summary.isCleared;
      }
    }
  }

  /** Notes that nothing of what's long in the trash is in the storage any more, and returns what has to be removed for that. */
  private async clearOld(): Promise<Work[]> {
    this.noteTrashed();
    const old: Work[] = [];
    for (const work of this.work.values()) {
      const { summary, files, details } = work;
      if (!this.isOld(summary)) continue;
      const { cleared = {} } = summary.info;
      if (await files.clear({ ...cleared, [this.number]: (cleared[this.number] ?? 0) + 1 })) {
        summary.info = { ...summary.info, cleared: joinCounts(cleared, details.cleared) };
        old.push(work);
      } else summary.isCleared = true;
    }
    return old;
  }

  /** A document that comes back is taken from this device's own trash, with everything it had. */
  private async takeBack({ id, summary, files }: Work) {
    if (summary.info.trashed.v || summary.at !== null) return;
    const from = await this.vault.inTrash(id);
    if (!from) return;
    const { folder, name } = summary.info.place.v;
    const path = await this.vault.putIn(from, folder, name);
    summary.at = path;
    this.changed.push(path);
    if (await files.scan({ folder: this.vault.locate(path), path })) this.countChange(summary);
  }

  private stagedFolder = (id: string) => join(this.vault.root, `${UNFINISHED}${id}`);

  /** Takes over and uploads what's in the documents. */
  private async exchange(again: (path: string) => void) {
    await each(this.work.values(), DOCUMENTS_AT_ONCE, async (work) => {
      const { id, summary, details, files, digests } = work;
      files.noteCleared(summary.info.cleared);
      if (summary.info.trashed.v) {
        delete summary.isOpen;
        for (const key of Object.keys(this.state.damaged)) if (key.split("/")[1] === id) delete this.state.damaged[key];
        await this.state.saveDetails(id, details);
        Object.assign(summary.theirs, digests);
        return;
      }
      const path = summary.at;
      const { changes } = summary.info;
      delete details.toRemove;
      await this.alone(work, again, async () => {
        const place: Place = path === null ? { folder: this.stagedFolder(id), path } : { folder: this.vault.locate(path), path };
        if (path === null) {
          // It's put together where nobody sees it. What an earlier try left there still counts.
          await mkdir(place.folder, { recursive: true });
          await files.scan(place);
        }
        const isUnnoted = (this.state.isNew || !summary.mine) && path !== null && Object.keys(details.theirs).length > 0;
        const { missing, changed, hasNews, isChanged } = await files.exchange(place, this.wanted.get(id));
        if (isChanged || (isUnnoted && hasNews)) this.countChange(summary);
        Object.assign(summary.theirs, digests);
        for (const key of missing) this.missing.add(key);
        this.changed.push(...changed);
        const { notebook } = summary.info;
        if (path !== null && notebook) {
          const before = await this.readDocument(path);
          if (JSON.stringify(before?.notebook) !== JSON.stringify(notebook)) {
            summary.info = { ...summary.info, notebook: await this.vault.takeNotebook(path, notebook) };
            this.changed.push(`${path}/document.json`);
          }
        }
        if (missing.some((key) => !this.isGone(key))) summary.isOpen = true;
        else delete summary.isOpen;
        if (!missing.length) summary.here = changes;
        summary.missing = missing.filter((key) => this.missingFor(key) > MISSING_MS).sort();
        if (!summary.missing.length) delete summary.missing;
      });
    });
  }

  /** Puts documents where they belong: new ones, moved ones and deleted ones. */
  private async putAway(again: (path: string) => void) {
    for (const work of this.work.values()) if (work.summary.at !== null && work.summary.info.trashed.v) await this.alone(work, again, () => this.throwAway(work, work.summary.at!, again));

    let left = [...this.work.values()].filter(({ summary, files }) => {
      const { info, at } = summary;
      return !info.trashed.v && (at === null ? files.hasPages() : !this.isAt(at, info.place.v));
    });
    for (let isStuck = false; left.length; ) {
      const stay: Work[] = [];
      for (const work of left) {
        let isDone = false;
        const isPossible = await this.alone(work, again, async () => void (isDone = await this.place(work, isStuck)));
        if (isPossible && !isDone) stay.push(work);
      }
      // Two that want each other's place: one of them goes somewhere else first.
      if (stay.length === left.length) {
        if (isStuck) break;
        isStuck = true;
      } else isStuck = false;
      left = stay;
    }
  }

  /** Another device deleted it. */
  private async throwAway({ summary, files }: Work, at: string, again: (path: string) => void): Promise<void> {
    await this.options.beforeTrash?.(at);
    // Something may have been written in it since the start of this.
    if (await files.scan({ folder: this.vault.locate(at), path: at })) this.countChange(summary);
    if (!summary.info.trashed.v) return again(at);
    const folder = await this.vault.trash(at);
    summary.at = null;
    // Or even in that moment. Then it comes back.
    if (await files.scan({ folder, path: null })) this.countChange(summary);
    if (!summary.info.trashed.v) {
      const { v } = summary.info.place;
      summary.at = await this.vault.putIn(folder, v.folder, v.name);
      if (summary.at !== at) this.options.moved?.(at, summary.at);
      this.changed.push(at, summary.at);
      return;
    }
    this.options.trashed?.(at);
    this.changed.push(at);
  }

  /** Puts a document in its place, unless something else is there. With `isStuck`, a new one goes next to it, and one that's in the way makes room. */
  private async place({ id, summary }: Work, isStuck: boolean): Promise<boolean> {
    const { at, info } = summary;
    const { folder, name } = info.place.v;
    const target = pathFor(info.place.v);
    const isFree = await this.isFree(target, at);
    if (at === null) {
      if (!isFree && !isStuck) return false;
      const { kind, createdAt, notebook } = info;
      const staged = this.stagedFolder(id);
      for (const inside of ["pages", "assets"]) await mkdir(join(staged, inside), { recursive: true });
      await writeAtomic(join(staged, "document.json"), JSON.stringify({ format: 1, id, kind, createdAt, ...(notebook && { notebook }) } satisfies DocumentFile));
      const path = await this.vault.putIn(staged, folder, name).catch(() => this.vault.putIn(staged, "", name));
      summary.at = path;
      this.changed.push(path);
      return true;
    }
    if (isFree) {
      await mkdir(join(this.vault.root, ...folder.split("/")), { recursive: true });
      await this.relocate(summary, at, target);
      return true;
    }
    const inTheWay = isStuck && Object.values(this.state.documents).find((other) => other.at !== null && nameKey(other.at) === nameKey(target));
    if (!inTheWay || this.isAt(inTheWay.at!, inTheWay.info.place.v)) return false;
    const { v } = inTheWay.info.place;
    const from = inTheWay.at!;
    inTheWay.at = await this.vault.putIn(this.vault.locate(from), v.folder, v.name);
    this.options.moved?.(from, inTheWay.at);
    this.changed.push(from, inTheWay.at);
    return false;
  }

  private async relocate(summary: Summary, from: string, wanted: string) {
    await renameWithRetry(this.vault.locate(from), this.vault.locate(wanted));
    const to = await this.vault.asOnDisk(wanted);
    summary.at = to;
    this.options.moved?.(from, to);
    this.changed.push(from, to);
    // A renamed folder arrives as new places for what's in it; the old one is empty then.
    for (let folder = parentOf(from); folder; folder = parentOf(folder)) {
      if (!(await rmdir(this.vault.locate(folder)).then(() => true, () => false))) break;
    }
  }

  private async isFree(target: string, except: string | null): Promise<boolean> {
    if (except === null || nameKey(target) !== nameKey(except)) return !(await this.vault.isTaken(target));
    // Only other capitals. For Windows that's the document itself; on Linux it can be another one.
    const [there, own] = await Promise.all([target, except].map((path) => stat(this.vault.locate(path)).catch(() => null)));
    return !there || there.ino === own?.ino;
  }

  private copyOf({ info, missing }: Summary, id: string, mine: Listing): string {
    const sorted = (names: Record<string, string>) => Object.fromEntries(Object.entries(names).sort(([p], [q]) => (p < q ? -1 : 1)));
    return JSON.stringify({ format: 1, id, ...info, pages: sorted(mine.pages), lists: sorted(mine.lists), assets: sorted(mine.assets), ...(missing && { missing }) } satisfies DocumentCopy);
  }

  /** Whether the details differ from those in the uploaded copy. What's in the document isn't looked at. */
  private copyChanged(id: string, summary: Summary): boolean {
    return !this.work.has(id) && summary.info !== undefined && summary.sent !== digestOf(JSON.stringify(summary.info));
  }

  private async uploadCopies() {
    await each(this.work.values(), 8, async ({ id, summary, files }) => {
      const text = this.copyOf(summary, id, files.uploaded());
      const digest = digestOf(text);
      if (digest !== summary.mine) await this.storage.write(`documents/${id}/${this.device}.json`, new TextEncoder().encode(text));
      summary.mine = digest;
      summary.sent = digestOf(JSON.stringify(summary.info));
    });
    if (this.isUploaded()) return;
    const text = this.deviceFile();
    await this.state.send(digestOf(text));
    await this.storage.write(`devices/${this.device}.json`, new TextEncoder().encode(text));
    this.state.sent();
  }
}
