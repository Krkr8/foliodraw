import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/**
 * Where devices leave their copies for each other: a folder, or Google Drive.
 * Keys look like paths, with `/` between their parts:
 *
 * - `devices/<device>.json`: which documents it has, with a digest of each of
 *   the next ones
 * - `documents/<docId>/<device>.json`: a document's details, with a digest of
 *   everything in it
 * - `pages/<docId>/<pageId>/<device>.json`
 * - `lists/<docId>/<listId>.json` and `assets/<docId>/<file>`: never change, so
 *   one device uploads them for all
 *
 * A device writes only its own files. The digests lead from one file to the
 * next, so a file that's still on its way is recognized, and one look at
 * `devices` is enough to know that nothing is new.
 */
export interface Storage {
  /** The devices that have a file, each with a text that changes when the file does. */
  devices(): Promise<{ id: string; version: string }[]>;
  /** null if it isn't there, or not yet. */
  read(key: string): Promise<Uint8Array | null>;
  /** The same for large files: puts it at a path. False if it isn't there. */
  fetch(key: string, path: string): Promise<boolean>;
  /** Replaces the file completely or not at all. */
  write(key: string, content: Uint8Array | { path: string }): Promise<void>;
  remove(key: string): Promise<void>;
  /** Says when something may have changed. Returns how to stop that. */
  watch?(changed: () => void): () => void;
  /** Breaks off whatever is going on. Nothing is asked of it after that. */
  close?(): void;
}

/** The storage can't be used right now. The message is for the user. */
export class StorageProblem extends Error {
  override name = "StorageProblem";
  /** It goes on once the user has signed in again. */
  needsSignIn = false;
}

/** For the user, instead of the system's own words. */
export function explain(error: unknown, place: string, document?: string): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOSPC" || code === "EDQUOT") return `There's no space left for ${place}.`;
  // Windows says any of these when another program uses a file.
  if (document && (code === "EBUSY" || (process.platform === "win32" && (code === "EACCES" || code === "EPERM")))) return `FolioDraw can't change “${document}” right now. Maybe another program has it open.`;
  if (document) return explain(error, `“${document}”`);
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return `FolioDraw may not write to ${place}.`;
  return code ? `Something went wrong with ${place} (${code}).` : message;
}

/** The same as a page's `rev`. */
export const digestOf = (content: string | Uint8Array) => createHash("sha256").update(content).digest("base64");

export async function digestOfFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("base64");
}

/** Runs an action for each item, a few at a time. After a failure it starts no more, and throws once the others are done. */
export async function each<T>(items: Iterable<T>, atOnce: number, action: (item: T) => Promise<void>): Promise<void> {
  const left = [...items].reverse();
  const failures: unknown[] = [];
  const work = async () => {
    while (left.length && !failures.length) await action(left.pop()!).catch((error) => void failures.push(error));
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, left.length) }, work));
  if (failures.length) throw failures[0];
}
