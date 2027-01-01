import { app, BrowserWindow, ipcMain, Menu, net, powerMonitor, shell } from "electron";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ORIGIN, registerAppScheme, serveApp } from "./appProtocol";
import { guardClose } from "./closeGuard";
import { registerIpc } from "./ipc";
import { LibraryStore } from "./library";
import { removeFinished, stopPrinting } from "./pdf";
import { deviceNumber, SettingsStore } from "./settings";
import { Account } from "./sync/account";
import { GOOGLE } from "./sync/google";
import { SyncHolder } from "./sync/holder";
import { systemSafe } from "./sync/safe";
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

/** Lets the window save what's in a document. Without an answer, for example because it's closing, it goes on. */
function askWindow(path: string): Promise<void> {
  return new Promise((resolve) => {
    if (!window) return resolve();
    const done = () => {
      clearTimeout(timer);
      ipcMain.off("sync:saved", answer);
      resolve();
    };
    const answer = (_event: unknown, saved: string) => saved === path && done();
    const timer = setTimeout(done, 5000);
    ipcMain.on("sync:saved", answer);
    window.webContents.send("sync:save", path);
  });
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
    const onDevice = (id: string) => window?.webContents.send("device:changed", deviceNumber(id));
    const changed = (paths: string[]) => window?.webContents.send("vault:changed", paths);
    const sync = new SyncHolder(
      settings,
      {
        endpoints: process.env.FOLIODRAW_TEST && process.env.FOLIODRAW_GOOGLE ? JSON.parse(process.env.FOLIODRAW_GOOGLE) : GOOGLE,
        account: new Account(join(app.getPath("userData"), "google.json"), systemSafe),
        // Nothing of it belongs in the browser's own store.
        fetch: (url, init) => net.fetch(url, { ...init, cache: "no-store", credentials: "omit" }),
        open: (url) => void shell.openExternal(url),
      },
      {
        changed,
        moved: (from, to) => void vaults.follow(from, to),
        beforeTrash: (path) => askWindow(path),
        trashed: (path) => window?.webContents.send("sync:trashed", path),
        onDevice,
        onView: (view) => window?.webContents.send("sync:changed", view),
      },
      process.env.FOLIODRAW_TEST ? { quietMs: 300, everyMs: 2000 } : undefined,
    );
    const vaults = new VaultHolder(settings, changed, sync, onDevice);
    powerMonitor.on("resume", () => void sync.now());
    const library = new LibraryStore(join(app.getPath("userData"), "library.json"));
    registerIpc({ settings, library, updater, vaults, sync });
    createWindow(
      deviceNumber(vaults.device),
      () => vaults.idle(),
      () => updater.keptOpen(),
    );
    updater.start();
    // Lets tool/test-update.mjs see which version came back after an update.
    if (process.env.FOLIODRAW_TEST) writeFileSync(join(app.getPath("userData"), "running.txt"), `${app.getVersion()} ${process.pid}`);
  });
}
