import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { join } from "node:path";
import type { Settings } from "../shared/settings";
import type { SettingsStore, StoredSettings } from "./settings";
import type { Updater } from "./update/updater";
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

export function registerIpc({ settings, updater, vaults }: { settings: SettingsStore; updater: Updater; vaults: VaultHolder }) {
  const visible = ({ deviceId: _id, vault: _vault, recent: _recent, ...rest }: StoredSettings): Settings => rest;

  handle("version", () => app.getVersion());

  handle("settings:get", () => visible(settings.get()));
  handle("settings:set", (changes: Partial<Settings>) => visible(settings.set(changes)));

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
  for (const method of ["tree", "createFolder", "createDocument", "open", "readPage", "writePage", "versions", "readVersion", "recordVersion", "addAsset", "readAsset", "trash"] as const) {
    handle(`vault:${method}`, (...args: unknown[]) => {
      const vault = vaults.current;
      return (vault[method] as (...args: unknown[]) => unknown).apply(vault, args);
    });
  }

  handle("update:get", () => updater.get());
  handle("update:check", () => updater.check());
  handle("update:install", () => updater.install());
}
