import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, chmod, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Fetch } from "./release";

const run = promisify(execFile);

/** Downloads a file completely, or leaves nothing behind. */
export async function downloadTo(
  url: string,
  path: string,
  onProgress: (part: number) => void = () => {},
  fetch: Fetch = globalThis.fetch,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`The download got ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  let done = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      done += chunk.length;
      if (total) onProgress(done / total);
      next(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), count, createWriteStream(path));
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

/** Swaps the folder `install.sh` made. The old version stays until the new one is in place. */
export async function installTar(archive: string, installDir: string): Promise<void> {
  const unpacked = `${installDir}.update`;
  const old = `${installDir}.old`;
  // Electron shows app.asar as a folder, which breaks deleting around it.
  const { noAsar } = process;
  process.noAsar = true;
  try {
    await rm(unpacked, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
    await mkdir(unpacked);
    await run("tar", ["-xzf", archive, "-C", unpacked]);
    const [folder] = await readdir(unpacked);
    const bundle = join(unpacked, folder ?? "", "bundle");
    await access(join(bundle, "foliodraw"));
    await rename(installDir, old);
    try {
      await rename(bundle, installDir);
    } catch (error) {
      await rename(old, installDir);
      throw error;
    }
    // The new version is in place; leftovers go at the next update.
    await rm(old, { recursive: true, force: true }).catch(() => {});
  } finally {
    await rm(unpacked, { recursive: true, force: true }).catch(() => {});
    process.noAsar = noAsar;
  }
}

/** Replaces the AppImage in one step; the running one keeps its open file. */
export async function installAppImage(file: string, target: string): Promise<void> {
  await chmod(file, 0o755);
  await rename(file, target);
}
