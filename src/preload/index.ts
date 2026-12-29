import { contextBridge, ipcRenderer } from "electron";
import type { FolioBridge } from "../shared/bridge";

const ask =
  (channel: string) =>
  async (...args: unknown[]) => {
    const { value, error } = await ipcRenderer.invoke(channel, ...args);
    // Electron would wrap the message in its own text; this keeps it readable.
    if (error !== undefined) throw new Error(error);
    return value;
  };

const listen =
  <T>(channel: string) =>
  (listener: (value: T) => void) => {
    const handler = (_event: unknown, value: T) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => void ipcRenderer.off(channel, handler);
  };

const bridge: FolioBridge = {
  isTest: process.env.FOLIODRAW_TEST === "1",
  version: ask("version"),
  onBeforeClose: (save) =>
    listen<void>("window:before-close")(() => {
      save().then(
        () => ipcRenderer.send("window:saved", true),
        () => ipcRenderer.send("window:saved", false),
      );
    }),
  saveAs: ask("saveAs"),
  pdf: {
    print: ask("pdf:print"),
    finish: ask("pdf:finish"),
  },
  library: {
    get: ask("library:get"),
    set: ask("library:set"),
  },
  settings: {
    get: ask("settings:get"),
    set: ask("settings:set"),
  },
  vault: {
    root: ask("vault:root"),
    missing: ask("vault:missing"),
    find: ask("vault:find"),
    suggested: ask("vault:suggested"),
    pick: ask("vault:pick"),
    use: ask("vault:use"),
    tree: ask("vault:tree"),
    createFolder: ask("vault:createFolder"),
    createDocument: ask("vault:createDocument"),
    open: ask("vault:open"),
    pathOf: ask("vault:pathOf"),
    readPage: ask("vault:readPage"),
    readPageIfChanged: ask("vault:readPageIfChanged"),
    writePage: ask("vault:writePage"),
    addPage: ask("vault:addPage"),
    deletedPages: ask("vault:deletedPages"),
    movePage: ask("vault:movePage"),
    changePage: ask("vault:changePage"),
    changeNotebook: ask("vault:changeNotebook"),
    versions: ask("vault:versions"),
    readVersion: ask("vault:readVersion"),
    keepVersion: ask("vault:keepVersion"),
    addAsset: ask("vault:addAsset"),
    readAsset: ask("vault:readAsset"),
    rename: ask("vault:rename"),
    move: ask("vault:move"),
    trash: ask("vault:trash"),
    recent: ask("vault:recent"),
    opened: ask("vault:opened"),
    onChange: listen("vault:changed"),
  },
  update: {
    get: ask("update:get"),
    check: ask("update:check"),
    install: ask("update:install"),
    onChange: listen("update:changed"),
  },
};

contextBridge.exposeInMainWorld("folio", bridge);
