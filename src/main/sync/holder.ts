import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { SyncPreview, SyncView, SyncWay } from "../../shared/sync";
import { deviceIn, type SettingsStore, type StoredSettings } from "../settings";
import { OWN_FOLDER, type Vault } from "../vault/vault";
import { createSync, knownDocuments, type Sync, type SyncOptions, type Timing } from "./engine";
import type { Account } from "./account";
import { driveStorage } from "./driveStorage";
import { folderStorage } from "./folderStorage";
import { Access, signIn, type Fetch, type GoogleEndpoints } from "./google";
import { explain, StorageProblem, type Storage } from "./storage";

/** In a folder with other things in it, everything goes in here. */
const SUBFOLDER = "FolioDraw sync";
const LAST_SYNC_MS = 10_000;
const LAST_STOP_MS = 3_000;
/** What can be in a folder for syncing. Another program may bring it in any order. */
const PARTS = ["devices", "documents", "pages", "lists", "assets"];

const isDirectory = (path: string) => stat(path).then((found) => found.isDirectory(), () => false);
const isInside = (path: string, folder: string) => {
  const way = relative(folder, path);
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && way !== path);
};

/** What the holder needs for Google Drive. */
export interface GoogleOptions {
  endpoints: GoogleEndpoints;
  account: Account;
  fetch: Fetch;
  /** Opens a page in the user's browser. */
  open: (url: string) => void;
}

/** Sync for the vault in use, if someone turned it on for that one. */
export class SyncHolder {
  private vault: Vault | null = null;
  private sync: Sync | null = null;
  private signingIn: AbortController | null = null;
  /** From a sign-in that isn't in use yet. */
  private token = "";

  constructor(
    private readonly settings: SettingsStore,
    private readonly google: GoogleOptions,
    private readonly events: Omit<SyncOptions, "onStatus" | "copied"> & {
      onView: (view: SyncView) => void;
      /** This device has another id in its vault from now on. */
      onDevice: (id: string) => void;
    },
    private readonly timing?: Timing,
  ) {}

  /** The vault changed. */
  attach(vault: Vault) {
    void this.sync?.stop();
    this.sync = null;
    this.vault = vault;
    const { sync } = this.settings.get();
    if (sync?.vault === vault.root) this.start(vault, sync);
    else this.events.onView(this.view());
  }

  private drive(token: () => string | Promise<string>): Storage {
    const { endpoints, fetch } = this.google;
    return driveStorage(endpoints, new Access(endpoints, token, fetch), { fetch });
  }

  private start(vault: Vault, place: NonNullable<StoredSettings["sync"]>) {
    const { onView, onDevice, ...events } = this.events;
    const storage = "folder" in place ? folderStorage(place.folder) : this.drive(() => this.google.account.load());
    const sync = createSync(vault, storage, vault.deviceId, {
      ...events,
      onStatus: ({ state }) => this.sync === sync && state !== "off" && onView(this.view()),
      copied: async () => {
        await sync.stop();
        if (this.sync !== sync) return;
        // The other one keeps the id. What it wrote comes in like from any other device.
        vault.deviceId = deviceIn(this.settings.set({ deviceId: randomUUID() }).deviceId, vault.root);
        onDevice(vault.deviceId);
        this.start(vault, place);
      },
    });
    this.sync = sync;
    sync.start(this.timing);
    onView(this.view());
  }

  view(): SyncView {
    const { sync } = this.settings.get();
    const canUseDrive = !!this.google.endpoints.clientId;
    if (!this.sync || !sync) return { way: null, canUseDrive, status: { state: "off", waiting: 0, damaged: 0 } };
    return { ...("folder" in sync ? { way: "folder", folder: sync.folder } : { way: "drive" }), canUseDrive, status: this.sync.status };
  }

  /** What would happen with this folder. The message of an error is for the user. */
  async preview(chosen: string): Promise<SyncPreview> {
    const vault = this.current();
    const [folder, root] = await Promise.all([realpath(chosen), realpath(vault.root)]);
    if (isInside(folder, root) || isInside(root, folder)) throw new Error("Choose a folder outside your vault.");
    const names = (await readdir(folder)).filter((name) => !name.startsWith("."));
    const isOurs = names.includes("devices") || names.every((name) => PARTS.includes(name));
    const place = isOurs ? folder : join(folder, SUBFOLDER);
    return { ...(await this.compare("folder", (await isDirectory(place)) ? folderStorage(place) : null)), folder: place };
  }

  private async compare(way: SyncWay, storage: Storage | null): Promise<SyncPreview> {
    const [{ paths }, there] = await Promise.all([this.current().documents(), storage ? knownDocuments(storage) : new Set<string>()]);
    return { way, here: paths.size, there: there.size, both: [...paths.keys()].filter((id) => there.has(id)).length };
  }

  /** Lets the user sign in to Google in their browser, and says what would happen with that Drive. */
  async signIn(): Promise<SyncPreview> {
    this.current();
    this.signingIn?.abort();
    const { signal } = (this.signingIn = new AbortController());
    const { endpoints, account, fetch, open } = this.google;
    const token = await signIn(endpoints, { fetch, open, signal });
    const preview = await this.compare("drive", this.drive(() => token));
    const isSafe = await account.isSafe();
    if (signal.aborted) throw new Error("Signing in was cancelled.");
    this.token = token;
    return { ...preview, ...(!isSafe && { isUnprotected: true }) };
  }
  cancelSignIn() {
    this.signingIn?.abort();
    this.token = "";
  }

  /** Turns it on with a folder from `preview`, or without one with the Drive from `signIn`. If that doesn't work, everything stays as it was. */
  async use(folder?: string): Promise<SyncView> {
    const vault = this.current();
    const { token } = this;
    if (folder === undefined && !token) throw new Error("Sign in to Google first.");
    const isKnown = await this.tryOut(folder, token, vault.deviceId);
    if (folder === undefined) await this.google.account.save(token);
    const { sync: before } = this.settings.get();
    const isSame = before?.vault === vault.root && (folder === undefined ? "drive" in before : "folder" in before && before.folder === folder);
    const stay = () => {
      if (this.vault !== vault) throw new Error("You opened another vault in the meantime. Turn sync on again.");
    };
    stay();
    await this.sync?.stop();
    stay();
    try {
      // What's noted belongs to another place, or to one that was emptied.
      if (!isSame || !isKnown) await rm(join(vault.root, OWN_FOLDER, "sync"), { recursive: true, force: true });
      stay();
      this.settings.set({ sync: { vault: vault.root, ...(folder === undefined ? { drive: true } : { folder }) } });
    } catch (error) {
      if (this.vault === vault) this.attach(vault);
      throw error;
    }
    this.start(vault, this.settings.get().sync!);
    this.token = "";
    if (folder !== undefined) await this.google.account.forget();
    return this.view();
  }

  /** Throws if nothing can be written there. Returns whether this device has been there before. */
  private async tryOut(folder: string | undefined, token: string, device: string): Promise<boolean> {
    try {
      if (folder !== undefined) {
        await mkdir(folder, { recursive: true });
        const file = join(folder, `.${randomUUID()}.tmp`);
        await writeFile(file, "");
        await rm(file);
      }
      const storage = folder === undefined ? this.drive(() => token) : folderStorage(folder);
      return (await storage.devices()).some(({ id }) => id === device);
    } catch (error) {
      throw error instanceof StorageProblem ? error : new Error(explain(error, "this folder"));
    }
  }

  async off(): Promise<SyncView> {
    const { sync } = this;
    this.sync = null;
    this.settings.set({ sync: undefined });
    await sync?.stop();
    // Taking FolioDraw's access away at Google would sign out the user's other computers too.
    await this.google.account.forget();
    this.events.onView(this.view());
    return this.view();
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
    await Promise.race([this.sync.stop(), wait(LAST_STOP_MS)]);
  }

  private current(): Vault {
    if (!this.vault) throw new Error("Choose a folder for your documents first.");
    return this.vault;
  }
}
