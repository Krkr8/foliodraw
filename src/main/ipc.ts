import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { basename, dirname, extname, join } from "node:path";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";
import type { LibraryStore } from "./library";
import { finishPdf, printPdf } from "./pdf";
import type { SettingsStore, StoredSettings } from "./settings";
import type { Updater } from "./update/updater";
import { writeAtomic } from "./vault/atomicWrite";
import type { VaultHolder } from "./vault/holder";

/** Answers with the value or the error's message; the preload script unpacks it. */
function handle<Args extends unknown[]>(channel: string, action: (...args: Args) => unknown) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { value: await action(...(args as Args)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function registerIpc({ settings, library, updater, vaults }: { settings: SettingsStore; library: LibraryStore; updater: Updater; vaults: VaultHolder }) {
  const visible = ({ deviceId: _id, vault: _vault, recent: _recent, ...rest }: StoredSettings): Settings => rest;

  handle("version", () => app.getVersion());

  let exportFolder = app.getPath("documents");
  handle("saveAs", async (name: string, bytes: Uint8Array) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const extension = extname(name).slice(1);
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: join(exportFolder, basename(name)),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (canceled || !filePath) return false;
    await writeAtomic(filePath, bytes);
    exportFolder = dirname(filePath);
    return true;
  });

  handle("pdf:print", printPdf);
  handle("pdf:finish", finishPdf);

  handle("library:get", () => library.get());
  handle("library:set", (items: unknown[]) => library.set(items));

  handle("settings:get", () => visible(settings.get()));
  handle("settings:set", (changes: Partial<Settings>) => {
    const known = Object.entries(changes).filter(([name]) => Object.hasOwn(DEFAULT_SETTINGS, name));
    return visible(settings.set(Object.fromEntries(known)));
  });

  handle("vault:root", () => vaults.root);
  handle("vault:missing", () => vaults.missing);
  handle("vault:find", () => vaults.find());
  handle("vault:suggested", () => join(app.getPath("documents"), "FolioDraw"));
  handle("vault:pick", async () => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
    return canceled ? null : filePaths[0]!;
  });
  handle("vault:use", (folder: string) => vaults.use(folder));
  handle("vault:recent", () => vaults.recent());
  handle("vault:opened", (path: string | null) => vaults.opened(path));
  handle("vault:rename", (path: string, name: string) => vaults.rename(path, name));
  handle("vault:move", (path: string, folder: string) => vaults.move(path, folder));
  const methods = [
    "tree",
    "createFolder",
    "createDocument",
    "importPdf",
    "insertPdf",
    "open",
    "pathOf",
    "readPage",
    "readPageIfChanged",
    "writePage",
    "addPage",
    "deletedPages",
    "movePage",
    "changePage",
    "changeNotebook",
    "versions",
    "readVersion",
    "keepVersion",
    "addAsset",
    "readAsset",
    "readAssetPart",
    "trash",
  ] as const;
  for (const method of methods) {
    handle(`vault:${method}`, (...args: unknown[]) => {
      const vault = vaults.current;
      return (vault[method] as (...args: unknown[]) => unknown).apply(vault, args);
    });
  }

  handle("update:get", () => updater.get());
  handle("update:check", () => updater.check());
  handle("update:install", () => updater.install());
}
