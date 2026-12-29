import { mkdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { SettingsStore } from "../settings";
import { Vault } from "./vault";

/** The vault in use, which the user can change while the app runs. */
export class VaultHolder {
  private vault: Vault | null = null;

  constructor(private readonly settings: SettingsStore) {
    const { vault } = settings.get();
    if (vault) this.vault = this.make(vault);
  }

  get root(): string | null {
    return this.vault?.root ?? null;
  }

  get current(): Vault {
    if (!this.vault) throw new Error("Choose a folder for your documents first.");
    return this.vault;
  }

  async use(folder: string): Promise<void> {
    if (!isAbsolute(folder)) throw new Error("That isn't a folder.");
    await mkdir(folder, { recursive: true });
    this.vault = this.make(folder);
    this.settings.set({ vault: folder });
  }

  private make(folder: string): Vault {
    return new Vault(folder, this.settings.get().deviceId);
  }
}
