import { readFileSync, renameSync, writeFileSync } from "node:fs";

export interface Settings {
  /** The folder with the user's documents; missing until they choose one. */
  vault?: string;
  checkForUpdates: boolean;
}

const DEFAULTS: Settings = { checkForUpdates: true };

/** Settings on this device, kept in the app's own data folder. */
export class SettingsStore {
  private settings: Settings;

  constructor(private readonly file: string) {
    let saved: Partial<Settings> = {};
    try {
      saved = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // First start, or a damaged file: use the defaults.
    }
    this.settings = { ...DEFAULTS, ...saved };
  }

  get(): Settings {
    return this.settings;
  }

  set(changes: Partial<Settings>): Settings {
    this.settings = { ...this.settings, ...changes };
    writeFileSync(`${this.file}.new`, JSON.stringify(this.settings, null, 2));
    renameSync(`${this.file}.new`, this.file);
    return this.settings;
  }
}
