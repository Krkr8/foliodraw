import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const RETRY_FOR_MS = 1000;

/** On Windows a virus scanner may hold a file for a moment. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  const deadline = Date.now() + RETRY_FOR_MS;
  for (;;) {
    try {
      return await rename(from, to);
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

/** Replaces a file completely or not at all, even if the power goes out. */
export async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  // Not made from the file's own name, which may already be as long as names can be.
  const temp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
  try {
    const file = await open(temp, "wx");
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await renameWithRetry(temp, path);
    await flushFolder(dirname(path));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
