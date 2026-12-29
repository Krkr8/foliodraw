import { watch } from "node:fs";
import { stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Vault } from "./vault";

const GROUP_MS = 200;

/** Reports paths that changed in the vault, except pages FolioDraw just saved itself. */
export function watchVault(vault: Vault, onChange: (paths: string[]) => void): () => void {
  /** Paths, and whether they appeared, went away or were renamed; otherwise only their content changed. */
  let changed = new Map<string, boolean>();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  // Windows also reports a folder whenever something in it is saved. What
  // happened inside is reported by itself, so that says nothing new.
  const isFolder = (path: string) => stat(join(vault.root, path)).then((found) => found.isDirectory(), () => false);

  const report = async () => {
    timer = undefined;
    const entries = [...changed];
    changed = new Map();
    const skip = await Promise.all(entries.map(async ([path, moved]) => (await vault.wroteLast(path)) || (!moved && (await isFolder(path)))));
    const outside = entries.flatMap(([path], i) => (skip[i] ? [] : [path]));
    if (outside.length > 0 && !stopped) onChange(outside);
  };

  const watcher = watch(vault.root, { recursive: true }, (event, name) => {
    if (!name) return;
    const path = name.split(sep).join("/");
    // Hidden files are FolioDraw's own, or half-written ones.
    if (path.split("/").some((part) => part.startsWith("."))) return;
    changed.set(path, event === "rename" || changed.get(path) === true);
    timer ??= setTimeout(() => void report(), GROUP_MS);
  });
  watcher.on("error", (error) => console.warn("Watching the vault stopped:", (error as NodeJS.ErrnoException).code));

  return () => {
    stopped = true;
    clearTimeout(timer);
    watcher.close();
  };
}
