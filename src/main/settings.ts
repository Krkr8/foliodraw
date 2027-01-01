import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";

export type StoredSettings = Settings & {
  /** The folder with the user's documents; missing until they choose one. */
  vault?: string;
  /** Documents opened last on this device, the newest first. */
  recent?: string[];
  /** Sync is on for this vault, through this folder or Google Drive. */
  sync?: { vault: string } & ({ folder: string } | { drive: true });
  /** Tells this device apart from the user's others when they sync. */
  deviceId: string;
};

/** Settings on this device, kept in the app's own data folder. */
export class SettingsStore {
  private settings: StoredSettings;

  constructor(private readonly file: string) {
    let saved: Partial<StoredSettings> = {};
    try {
      saved = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      // First start, or a damaged file: use the defaults.
      if (error instanceof SyntaxError) copyFileSync(file, `${file}.damaged`);
    }
    this.settings = { ...DEFAULT_SETTINGS, deviceId: randomUUID(), ...saved };
    if (!saved.deviceId) this.set({});
  }

  get(): StoredSettings {
    return this.settings;
  }

  set(changes: Partial<StoredSettings>): StoredSettings {
    this.settings = { ...this.settings, ...changes };
    const file = openSync(`${this.file}.new`, "w");
    try {
      writeSync(file, JSON.stringify(this.settings, null, 2));
      fsyncSync(file); // or a power cut could leave an empty file, and the vault would seem gone
    } finally {
      closeSync(file);
    }
    renameSync(`${this.file}.new`, this.file);
    return this.settings;
  }
}

/**
 * The id this device has in one of its vaults. With the same one in two vaults,
 * they would overwrite each other's files where they sync.
 */
export const deviceIn = (deviceId: string, root: string) => createHash("sha256").update(`${deviceId} ${root}`).digest("hex").slice(0, 32);

/** A device's id as a number from 1 to 2^31, which takes less space in files. */
export const deviceNumber = (deviceId: string) => (createHash("sha256").update(deviceId).digest().readUInt32BE() >>> 1) + 1;
