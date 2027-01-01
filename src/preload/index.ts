import { contextBridge, ipcRenderer, webUtils } from "electron";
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

/** Where a file is, so the main process can copy it without holding all of it. Files that aren't on a disk go as they are. */
const sourceOf = async (file: File) => webUtils.getPathForFile(file) || new Uint8Array(await file.arrayBuffer());

let device = Number(process.argv.find((argument) => argument.startsWith("--device="))?.slice("--device=".length));
listen<number>("device:changed")((number) => (device = number));

const bridge: FolioBridge = {
  isTest: process.env.FOLIODRAW_TEST === "1",
  device: () => device,
  version: ask("version"),
  onBeforeClose: (save, finish) =>
    listen<void>("window:before-close")(async () => {
      const saved = await save().then(
        () => true,
        () => false,
      );
      ipcRenderer.send("window:saved", saved);
      await finish();
      ipcRenderer.send("window:finished");
    }),
  freeMemory: () => ipcRenderer.invoke("memory:free"),
  saveAs: ask("saveAs"),
  pdf: {
    print: ask("pdf:print"),
    finish: ask("pdf:finish"),
    discard: ask("pdf:discard"),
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
    importPdf: async (parent, name, file, pages) => ask("vault:importPdf")(parent, name, await sourceOf(file), pages),
    insertPdf: async (docPath, after, file, pages) => ask("vault:insertPdf")(docPath, after, await sourceOf(file), pages),
    open: ask("vault:open"),
    pathOf: ask("vault:pathOf"),
    readPage: ask("vault:readPage"),
    pageText: ask("vault:pageText"),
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
    readAssetPart: ask("vault:readAssetPart"),
    rename: ask("vault:rename"),
    move: ask("vault:move"),
    trash: ask("vault:trash"),
    recent: ask("vault:recent"),
    opened: ask("vault:opened"),
    onChange: listen("vault:changed"),
  },
  sync: {
    get: ask("sync:get"),
    preview: ask("sync:preview"),
    signIn: ask("sync:sign-in"),
    cancelSignIn: ask("sync:cancel-sign-in"),
    use: ask("sync:use"),
    off: ask("sync:off"),
    now: ask("sync:now"),
    onChange: listen("sync:changed"),
    onSave: (save) =>
      listen<string>("sync:save")(async (path) => {
        await save(path).catch(() => {}); // then the file has all there is
        ipcRenderer.send("sync:saved", path);
      }),
    onTrashed: listen("sync:trashed"),
  },
  update: {
    get: ask("update:get"),
    check: ask("update:check"),
    install: ask("update:install"),
    onChange: listen("update:changed"),
  },
};

contextBridge.exposeInMainWorld("folio", bridge);
