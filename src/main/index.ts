import { app, BrowserWindow, Menu, shell } from "electron";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ORIGIN, registerAppScheme, serveApp } from "./appProtocol";
import { guardClose } from "./closeGuard";
import { registerIpc } from "./ipc";
import { LibraryStore } from "./library";
import { removeFinished, stopPrinting } from "./pdf";
import { deviceNumber, SettingsStore } from "./settings";
import { Updater } from "./update/updater";
import { VaultHolder } from "./vault/holder";
import { loadWindowState, saveWindowState } from "./windowState";

if (process.env.FOLIODRAW_USER_DATA) app.setPath("userData", process.env.FOLIODRAW_USER_DATA);
if (process.env.FOLIODRAW_TEST) {
  // Tests run several windows at once; covered ones must keep drawing.
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
}

// Excalidraw makes a small canvas for every stroke. The graphics chip takes more than three
// times as long for those as the processor, measured on Linux and Windows, and more memory.
app.commandLine.appendSwitch("disable-accelerated-2d-canvas");

// For every language in this list Electron downloads a dictionary from Google, even with spellcheck turned off.
app.on("session-created", (session) => session.setSpellCheckerLanguages([]));

let window: BrowserWindow | null = null;

function createWindow(device: number, finish: () => Promise<void>, onKeptOpen: () => void) {
  const stateFile = join(app.getPath("userData"), "window.json");
  const { bounds, maximized } = loadWindowState(stateFile);
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    ...bounds,
    minWidth: 480,
    minHeight: 400,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      additionalArguments: [`--device=${device}`],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (maximized) window.maximize();
  window.once("ready-to-show", () => window?.show());
  window.on("close", () => window && saveWindowState(stateFile, window));
  guardClose(window, finish, onKeptOpen);
  window.on("closed", () => {
    window = null;
    stopPrinting();
  });

  const { webContents } = window;
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const home = process.env.ELECTRON_RENDERER_URL ?? `${APP_ORIGIN}/index.html`;
  // The app is one page. Anything else, like a link to "/", would replace it.
  webContents.on("will-navigate", (event) => {
    if (event.url !== webContents.getURL()) event.preventDefault();
  });
  void window.loadURL(home);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerAppScheme();
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", removeFinished);
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    serveApp(join(import.meta.dirname, "../renderer"));
    const settings = new SettingsStore(join(app.getPath("userData"), "settings.json"));
    const updater = new Updater(
      () => settings.get().checkForUpdates,
      (status) => window?.webContents.send("update:changed", status),
    );
    const vaults = new VaultHolder(settings, (paths) => window?.webContents.send("vault:changed", paths));
    const library = new LibraryStore(join(app.getPath("userData"), "library.json"));
    registerIpc({ settings, library, updater, vaults });
    createWindow(
      deviceNumber(settings.get().deviceId),
      () => vaults.idle(),
      () => updater.keptOpen(),
    );
    updater.start();
    // Lets tool/test-update.mjs see which version came back after an update.
    if (process.env.FOLIODRAW_TEST) writeFileSync(join(app.getPath("userData"), "running.txt"), `${app.getVersion()} ${process.pid}`);
  });
}
