import { contextBridge, ipcRenderer } from "electron";
import type { FolioBridge } from "../shared/bridge";

const ask =
  (channel: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args);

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
  update: {
    get: ask("update:get"),
    check: ask("update:check"),
    install: ask("update:install"),
    onChange: listen("update:changed"),
  },
};

contextBridge.exposeInMainWorld("folio", bridge);
