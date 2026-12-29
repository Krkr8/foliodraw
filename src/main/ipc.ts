import { app, ipcMain } from "electron";
import type { Updater } from "./update/updater";

export function registerIpc({ updater }: { updater: Updater }) {
  ipcMain.handle("version", () => app.getVersion());
  ipcMain.handle("update:get", () => updater.get());
  ipcMain.handle("update:check", () => updater.check());
  ipcMain.handle("update:install", () => updater.install());
}
