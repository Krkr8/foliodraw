import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

export const tempDir = () => mkdtemp(join(tmpdir(), "foliodraw-test-"));

/** Starts the built app with its own data folder and waits for the whiteboard. */
export async function launchApp(
  opts: { userData?: string; vault?: string; env?: Record<string, string> } = {},
): Promise<LaunchedApp> {
  const made: string[] = [];
  const temp = async () => {
    const dir = await tempDir();
    made.push(dir);
    return dir;
  };
  const userData = opts.userData ?? (await temp());
  if (!opts.userData) {
    const vault = opts.vault ?? (await temp());
    await writeFile(join(userData, "settings.json"), JSON.stringify({ vault }));
  }
  const app = await _electron.launch({
    args: ["."],
    env: { ...(process.env as Record<string, string>), FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: userData, ...opts.env },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.__excalidraw && document.querySelector("canvas.interactive"));
  return {
    app,
    page,
    async close() {
      await app.close();
      await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })));
    },
  };
}
