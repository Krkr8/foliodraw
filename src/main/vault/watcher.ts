import { watch } from "node:fs";
import { sep } from "node:path";
import type { Vault } from "./vault";

const GROUP_MS = 200;

/** Reports paths that changed in the vault, except pages FolioDraw just saved itself. */
export function watchVault(vault: Vault, onChange: (paths: string[]) => void): () => void {
  let changed = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const report = async () => {
    timer = undefined;
    const paths = [...changed];
    changed = new Set();
    const own = await Promise.all(paths.map((path) => vault.wroteLast(path)));
    const outside = paths.filter((_, i) => !own[i]);
    if (outside.length > 0 && !stopped) onChange(outside);
  };

  const watcher = watch(vault.root, { recursive: true }, (_event, name) => {
    if (!name) return;
    const path = name.split(sep).join("/");
    // Hidden files are FolioDraw's own, or half-written ones.
    if (path.split("/").some((part) => part.startsWith("."))) return;
    changed.add(path);
    timer ??= setTimeout(() => void report(), GROUP_MS);
  });
  watcher.on("error", (error) => console.warn("Watching the vault stopped:", (error as NodeJS.ErrnoException).code));

  return () => {
    stopped = true;
    clearTimeout(timer);
    watcher.close();
  };
}
