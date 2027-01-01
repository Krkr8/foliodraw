import { randomBytes } from "node:crypto";
import { renameSync } from "node:fs";
import { chmod, copyFile, mkdir, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const RETRY_FOR_MS = 1000;

/** Something else changed the file since it was read. */
export class FileChanged extends Error {
  override name = "FileChanged";
}

/**
 * On Windows a virus scanner or another program may hold a file for a moment.
 * `mayReplace` is asked right before every attempt.
 */
export async function renameWithRetry(from: string, to: string, mayReplace: () => boolean = () => true): Promise<void> {
  const deadline = Date.now() + RETRY_FOR_MS;
  for (;;) {
    try {
      // Without waiting in between, so there's next to no time for another program.
      if (!mayReplace()) throw new FileChanged();
      return renameSync(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      const busy = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(code);
      if (!busy || Date.now() > deadline) throw error;
      await wait(50);
    }
  }
}

/** Makes a rename last through a power cut. Windows has no way to do this for a folder, and doesn't need it. */
async function flushFolder(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const folder = await open(path, "r");
  try {
    await folder.sync();
  } catch {
    // Some network drives can't; the file itself is complete either way.
  } finally {
    await folder.close();
  }
}

/**
 * Replaces a file completely or not at all, even if the power goes out.
 * Throws `FileChanged` if `mayReplace` says no in the last moment.
 */
export function writeAtomic(path: string, data: string | Uint8Array, mayReplace?: () => boolean): Promise<void> {
  return replace(
    path,
    async (temp) => {
      const file = await open(temp, "wx");
      try {
        await file.writeFile(data);
        await file.sync();
      } finally {
        await file.close();
      }
    },
    mayReplace,
  );
}

/** The same with a copy of another file, without reading all of it into memory. */
export function copyAtomic(from: string, path: string): Promise<void> {
  return replace(path, async (temp) => {
    await copyFile(from, temp);
    await chmod(temp, 0o644);
    const file = await open(temp, "r+");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
  });
}

async function replace(path: string, write: (temp: string) => Promise<void>, mayReplace?: () => boolean): Promise<void> {
  // Not made from the file's own name, which may already be as long as names can be.
  const temp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await write(temp);
    await renameWithRetry(temp, path, mayReplace);
    await flushFolder(dirname(path));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Makes a folder in a document, unless it's there. Fails if the document was moved or deleted: making that again would leave an empty one in its place. */
export async function makeFolderIn(document: string, name: string): Promise<string> {
  const folder = join(document, name);
  await mkdir(folder).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  return folder;
}
