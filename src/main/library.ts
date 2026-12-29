import { copyFile, readFile } from "node:fs/promises";
import { writeAtomic } from "./vault/atomicWrite";

/** Excalidraw's shape library, kept in the app's own data folder. */
export class LibraryStore {
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  async get(): Promise<unknown[]> {
    await this.saving;
    try {
      const items: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (Array.isArray(items)) return items;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      if (!(error instanceof SyntaxError)) throw error;
    }
    await copyFile(this.file, `${this.file}.damaged`);
    return [];
  }

  /** One after the other, so an older library never replaces a newer one. */
  set(items: unknown[]): Promise<void> {
    const saved = this.saving.then(() => writeAtomic(this.file, JSON.stringify(items)));
    this.saving = saved.catch(() => {});
    return saved;
  }
}
