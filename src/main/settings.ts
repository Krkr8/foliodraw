import { randomUUID } from "node:crypto";
import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";

export type StoredSettings = Settings & {
  /** The folder with the user's documents; missing until they choose one. */
  vault?: string;
  /** Documents opened last on this device, the newest first. */
  recent?: string[];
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
    writeFileSync(`${this.file}.new`, JSON.stringify(this.settings, null, 2));
    renameSync(`${this.file}.new`, this.file);
    return this.settings;
  }
}
