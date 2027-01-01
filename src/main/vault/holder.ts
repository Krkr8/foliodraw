import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { deviceIn, type SettingsStore } from "../settings";
import type { SyncHolder } from "../sync/holder";
import { Vault } from "./vault";
import { watchVault } from "./watcher";

const KEEP_RECENT = 10;

/** The vault in use, which the user can change while the app runs. */
export class VaultHolder {
  private vault: Vault | null = null;
  private stopWatching = () => {};

  constructor(
    private readonly settings: SettingsStore,
    private readonly changed: (paths: string[]) => void,
    private readonly sync?: SyncHolder,
    private readonly onDevice: (id: string) => void = () => {},
  ) {
    this.find();
  }

  /** The chosen folder, if it isn't there, for example on an unplugged drive. */
  get missing(): string | null {
    return this.vault ? null : (this.settings.get().vault ?? null);
  }

  /** Uses the chosen folder if it's there. */
  find(): boolean {
    const { vault } = this.settings.get();
    if (vault && existsSync(vault)) this.start(vault);
    return !!this.vault;
  }

  /** What this device is called in the vault. */
  get device(): string {
    return this.vault?.deviceId ?? this.settings.get().deviceId;
  }

  get root(): string | null {
    return this.vault?.root ?? null;
  }

  get current(): Vault {
    if (!this.vault) throw new Error("Choose a folder for your documents first.");
    return this.vault;
  }

  /** Waits until nothing is being written any more. */
  async idle(): Promise<void> {
    await this.vault?.idle();
    await this.sync?.finish();
  }

  async use(folder: string): Promise<void> {
    if (!isAbsolute(folder)) throw new Error("That isn't a folder.");
    await mkdir(folder, { recursive: true });
    this.settings.set({ vault: folder, ...(folder === this.settings.get().vault ? {} : { recent: [] }) });
    this.start(folder);
  }

  /** Documents opened on this device, the last one first. */
  recent(): string[] {
    return this.settings.get().recent ?? [];
  }

  opened(path: string | null) {
    // Closing the last document puts an empty first place, so none opens at the next start.
    const others = this.recent().filter((other) => other && other !== path);
    this.settings.set({ recent: [path ?? "", ...others].slice(0, KEEP_RECENT) });
  }

  async rename(path: string, name: string): Promise<string> {
    return this.follow(path, await this.current.rename(path, name));
  }

  async move(path: string, folder: string): Promise<string> {
    return this.follow(path, await this.current.move(path, folder));
  }

  /** Something was renamed or moved: the list of recent documents goes along. */
  follow(from: string, to: string): string {
    const recent = this.recent().map((path) => (path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path));
    this.settings.set({ recent });
    return to;
  }

  private start(folder: string) {
    this.stopWatching();
    this.vault = new Vault(folder, deviceIn(this.settings.get().deviceId, folder));
    this.onDevice(this.vault.deviceId);
    this.stopWatching = watchVault(this.vault, this.changed, (paths) => this.sync?.touched(paths));
    void this.vault.tidy();
    this.sync?.attach(this.vault);
  }
}
