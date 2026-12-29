import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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

/** Replaces a file completely or not at all, even if the power goes out. */
export async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    const file = await open(temp, "wx");
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await renameWithRetry(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
