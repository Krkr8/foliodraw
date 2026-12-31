import { watch } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { copyAtomic, writeAtomic } from "../vault/atomicWrite";
import { isId } from "../vault/ids";
import { StorageProblem, type Storage } from "./storage";

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Any folder that another program carries to the user's other computers, such as Syncthing or Nextcloud. */
export function folderStorage(root: string): Storage {
  const at = (key: string) => join(root, ...key.split("/"));
  /** Making it again could fill the place where a drive is plugged in at other times. */
  const check = async () => {
    const found = await stat(root).catch(() => null);
    if (!found?.isDirectory()) throw new StorageProblem("The folder for syncing isn't there right now.");
  };

  return {
    async devices() {
      await check();
      const names = await readdir(join(root, "devices")).catch((error) => {
        if (isMissing(error)) return [];
        throw error;
      });
      // Other names are a sync program's second copies.
      const ids = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).filter(isId);
      const found = await Promise.all(
        ids.map(async (id) => {
          const file = await stat(at(`devices/${id}.json`)).catch(() => null);
          return file ? [{ id, version: `${file.mtimeMs} ${file.size}` }] : [];
        }),
      );
      return found.flat();
    },

    async read(key) {
      try {
        return await readFile(at(key));
      } catch (error) {
        if (!isMissing(error)) throw error;
        await check();
        return null;
      }
    },

    async fetch(key, path) {
      try {
        await copyFile(at(key), path);
        return true;
      } catch (error) {
        if (!isMissing(error)) throw error;
        await check();
        return false;
      }
    },

    async write(key, content) {
      const path = at(key);
      const put = () => (content instanceof Uint8Array ? writeAtomic(path, content) : copyAtomic(content.path, path));
      try {
        await put();
      } catch (error) {
        if (!isMissing(error)) throw error;
        await check();
        await mkdir(dirname(path), { recursive: true });
        await put();
      }
    },

    remove: (key) => rm(at(key), { force: true }),

    watch(changed) {
      try {
        const watcher = watch(root, { recursive: true }, (_event, name) => {
          // The last file a device writes. Whatever comes later through another program is looked for every minute.
          if (!name || /^devices[\\/][\w-]+\.json$/.test(name)) changed();
        });
        watcher.on("error", () => watcher.close());
        return () => watcher.close();
      } catch {
        return () => {}; // it's also looked at every minute
      }
    },
  };
}
