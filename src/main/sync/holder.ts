import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { SyncPreview, SyncView } from "../../shared/sync";
import type { SettingsStore } from "../settings";
import { OWN_FOLDER, type Vault } from "../vault/vault";
import { createSync, knownDocuments, type Sync, type SyncOptions, type Timing } from "./engine";
import { folderStorage } from "./folderStorage";

/** In a folder with other things in it, everything goes in here. */
const SUBFOLDER = "FolioDraw sync";
const LAST_SYNC_MS = 10_000;
const OFF: SyncView = { folder: null, status: { state: "off", waiting: 0, damaged: 0 } };

const isDirectory = (path: string) => stat(path).then((found) => found.isDirectory(), () => false);
const isInside = (path: string, folder: string) => {
  const way = relative(folder, path);
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && way !== path);
};

/** Sync for the vault in use, if someone turned it on for that one. */
export class SyncHolder {
  private vault: Vault | null = null;
  private sync: Sync | null = null;

  constructor(
    private readonly settings: SettingsStore,
    private readonly events: Omit<SyncOptions, "onStatus"> & { onView: (view: SyncView) => void },
    private readonly timing?: Timing,
  ) {}

  /** The vault changed. */
  attach(vault: Vault) {
    void this.sync?.stop();
    this.sync = null;
    this.vault = vault;
    const { sync } = this.settings.get();
    if (sync?.vault === vault.root) this.start(sync.folder);
  }

  private start(folder: string) {
    const { onView, ...events } = this.events;
    this.sync = createSync(this.vault!, folderStorage(folder), this.settings.get().deviceId, { ...events, onStatus: () => onView(this.view()) });
    this.sync.start(this.timing);
    onView(this.view());
  }

  view(): SyncView {
    return this.sync ? { folder: this.settings.get().sync!.folder, status: this.sync.status } : OFF;
  }

  /** What would happen with this folder. The message of an error is for the user. */
  async preview(chosen: string): Promise<SyncPreview> {
    const vault = this.current();
    const [folder, root] = await Promise.all([realpath(chosen), realpath(vault.root)]);
    if (isInside(folder, root) || isInside(root, folder)) throw new Error("Choose a folder outside your vault.");
    const names = (await readdir(folder)).filter((name) => !name.startsWith("."));
    const isOurs = names.length === 0 || (await isDirectory(join(folder, "devices")));
    const place = isOurs ? folder : join(folder, SUBFOLDER);
    const [{ paths }, there] = await Promise.all([vault.documents(), (await isDirectory(place)) ? knownDocuments(folderStorage(place)) : new Set<string>()]);
    return { folder: place, here: paths.size, there: there.size, both: [...paths.keys()].filter((id) => there.has(id)).length };
  }

  /** Turns it on with a folder from `preview`. */
  async use(folder: string): Promise<SyncView> {
    const vault = this.current();
    await this.sync?.stop();
    await mkdir(folder, { recursive: true });
    // What's noted belongs to another folder, or to one that was emptied.
    const { deviceId } = this.settings.get();
    if (!(await folderStorage(folder).devices()).some(({ id }) => id === deviceId)) await rm(join(vault.root, OWN_FOLDER, "sync"), { recursive: true, force: true });
    this.settings.set({ sync: { vault: vault.root, folder } });
    this.start(folder);
    return this.view();
  }

  async off(): Promise<SyncView> {
    const { sync } = this;
    this.sync = null;
    this.settings.set({ sync: undefined });
    await sync?.stop();
    this.events.onView(OFF);
    return OFF;
  }

  async now(): Promise<SyncView> {
    await this.sync?.now();
    return this.view();
  }

  touched(paths: readonly string[]) {
    this.sync?.touched(paths);
  }

  /** Before the app quits: sends what's new, unless that takes long. */
  async finish(): Promise<void> {
    if (!this.sync) return;
    await Promise.race([this.sync.now(), wait(LAST_SYNC_MS)]);
    await this.sync.stop();
  }

  private current(): Vault {
    if (!this.vault) throw new Error("Choose a folder for your documents first.");
    return this.vault;
  }
}
