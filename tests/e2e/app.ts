import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

declare global {
  interface Window {
    __excalidraw: ExcalidrawImperativeAPI;
  }
}

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  close(): Promise<void>;
}

/** A folder that is deleted when all tests are done, passed or not. */
export const tempDir = () => mkdtemp(join(process.env.FOLIODRAW_TEST_TMP!, "data-"));

/** Starts the built app with its own data folder and waits for the whiteboard. */
export async function launchApp(
  opts: { userData?: string; vault?: string; env?: Record<string, string> } = {},
): Promise<LaunchedApp> {
  const userData = opts.userData ?? (await tempDir());
  if (!opts.userData) {
    const vault = opts.vault ?? (await tempDir());
    await writeFile(join(userData, "settings.json"), JSON.stringify({ vault }));
  }
  const app = await _electron.launch({
    args: ["."],
    env: { ...(process.env as Record<string, string>), FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: userData, ...opts.env },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.__excalidraw && document.querySelector("canvas.interactive"));
  return { app, page, close: () => app.close() };
}
