import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Vault } from "./vault";

const GROUP_MS = 200;

/** Reports paths that changed in the vault, except pages FolioDraw just saved itself. `onAny` hears of those too. */
export function watchVault(vault: Vault, onChange: (paths: string[]) => void, onAny: (paths: string[]) => void = () => {}): () => void {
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
    const folders = await Promise.all(entries.map(async ([path, moved]) => !moved && (await isFolder(path))));
    const paths = entries.flatMap(([path], i) => (folders[i] ? [] : [path]));
    if (paths.length > 0 && !stopped) onAny(paths);
    const skip = await Promise.all(paths.map((path) => vault.wroteLast(path)));
    const outside = paths.filter((_path, i) => !skip[i]);
    if (outside.length > 0 && !stopped) onChange(outside);
  };

  const heard = (event: string, name: string | null) => {
    if (!name) return;
    const path = name.split(sep).join("/");
    // Hidden files are FolioDraw's own, or half-written ones.
    if (path.split("/").some((part) => part.startsWith("."))) return;
    changed.set(path, event === "rename" || changed.get(path) === true);
    timer ??= setTimeout(() => void report(), GROUP_MS);
  };
  const failed = (error: unknown) => console.warn("Watching the vault stopped:", (error as NodeJS.ErrnoException).code);
  // One folder that may not be read is enough to make this fail. The interface
  // also looks for changes when its window gets the focus, and saving always checks.
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(vault.root, { recursive: true }, heard);
    watcher.on("error", failed);
  } catch (error) {
    failed(error);
  }

  return () => {
    stopped = true;
    clearTimeout(timer);
    watcher?.close();
  };
}
