import { contextBridge } from "electron";
import type { FolioBridge } from "../shared/bridge";

const bridge: FolioBridge = {
  isTest: process.env.FOLIODRAW_TEST === "1",
};

contextBridge.exposeInMainWorld("folio", bridge);
