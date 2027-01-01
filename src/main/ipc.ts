import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { basename, dirname, extname, join } from "node:path";
import type { FinalPdfPage, FinishedPdf } from "../shared/bridge";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings";
import { freeMemory } from "./freeMemory";
import type { LibraryStore } from "./library";
import { finishPdf, printPdf, takeFinished } from "./pdf";
import type { SettingsStore, StoredSettings } from "./settings";
import type { SyncHolder } from "./sync/holder";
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

export function registerIpc({ settings, library, updater, vaults, sync }: { sync: SyncHolder; settings: SettingsStore; library: LibraryStore; updater: Updater; vaults: VaultHolder }) {
  const visible = ({ deviceId: _id, vault: _vault, recent: _recent, sync: _sync, ...rest }: StoredSettings): Settings => rest;

  handle("version", () => app.getVersion());
  ipcMain.handle("memory:free", ({ sender }) => freeMemory(sender));

  let exportFolder = app.getPath("documents");
  handle("saveAs", async (name: string, content: Uint8Array | FinishedPdf) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const extension = extname(name).slice(1);
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: join(exportFolder, basename(name)),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    const to = canceled || !filePath ? null : filePath;
    if (!(content instanceof Uint8Array)) await takeFinished(content, to);
    else if (to) await writeAtomic(to, content);
    if (!to) return false;
    exportFolder = dirname(to);
    return true;
  });

  handle("pdf:print", printPdf);
  handle("pdf:finish", async (parts: Uint8Array[], title: string, over?: { docPath: string; pages: FinalPdfPage[] }) => {
    if (!over) return finishPdf({ parts, title });
    const files = [...new Set(over.pages.flatMap(({ pdf }) => (pdf ? [pdf.file] : [])))];
    const paths = new Map(await Promise.all(files.map(async (file) => [file, await vaults.current.assetPath(over.docPath, file)] as const)));
    return finishPdf({ parts, title, pages: over.pages.map(({ pdf, printed, ink }) => ({ printed, ink, ...(pdf && { original: { path: paths.get(pdf.file)!, page: pdf.page, of: pdf.of } }) })) });
  });

  handle("pdf:discard", (finished: FinishedPdf) => takeFinished(finished, null));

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
    "pageText",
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

  handle("sync:get", () => sync.view());
  handle("sync:preview", (folder: string) => sync.preview(folder));
  handle("sync:sign-in", () => sync.signIn());
  handle("sync:cancel-sign-in", () => sync.cancelSignIn());
  handle("sync:use", (folder?: string) => sync.use(folder));
  handle("sync:off", () => sync.off());
  handle("sync:now", () => sync.now());

  handle("update:get", () => updater.get());
  handle("update:check", () => updater.check());
  handle("update:install", () => updater.install());
}
