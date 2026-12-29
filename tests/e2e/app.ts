import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { Vault } from "../../src/main/vault/vault";
import type { PageSize } from "../../src/shared/types";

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

export async function createNotebook(vault: Vault, name: string, pages: number): Promise<string> {
  const path = await vault.createDocument("", name, "notebook");
  const [first] = (await vault.open(path)).pages;
  for (let i = 1; i < pages; i++) await vault.addPage(path, first!.id);
  return path;
}

/**
 * Starts the built app with its own data folder and waits until it can be used.
 * `screen` waits for that screen instead of a whiteboard. Without `userData`, it opens a new vault with one whiteboard, "Test",
 * a notebook with that many pages, or a PDF.
 */
export async function launchApp(
  opts: { userData?: string; vault?: string; document?: string | null; notebook?: number; pdf?: { bytes: Uint8Array; sizes: PageSize[] }; env?: Record<string, string>; args?: string[]; screen?: "broken" } = {},
): Promise<LaunchedApp> {
  const userData = opts.userData ?? (await tempDir());
  if (!opts.userData) {
    const vault = opts.vault ?? (await tempDir());
    const recent: string[] = [];
    const files = new Vault(vault, "test-device");
    if (opts.notebook) recent.push(await createNotebook(files, "Test", opts.notebook));
    else if (opts.pdf) recent.push(await files.importPdf("", "Test", opts.pdf.bytes, opts.pdf.sizes));
    else if (opts.document !== null) recent.push(await files.createDocument("", opts.document ?? "Test"));
    await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent }));
  }
  const app = await _electron.launch({
    args: [".", ...(opts.args ?? [])],
    env: { ...(process.env as Record<string, string>), FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: userData, ...opts.env },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8_000); // fail soon, not after the whole test time
  if (opts.screen) {
    await page.waitForSelector(`[data-screen=${opts.screen}]`);
    return { app, page, close: () => app.close() };
  }
  // Either a whiteboard is open and drawn, or there is something to choose.
  await page.waitForFunction(
    () => document.querySelector("[data-screen=welcome], [data-screen=empty]") || (window.__excalidraw && document.querySelector("canvas.interactive")),
  );
  return { app, page, close: () => app.close() };
}
