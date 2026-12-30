import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import type { PageFile } from "../../src/shared/types";

/** An A4 page and the gap below it. */
export const STEP = 1123 + 24;

/** Where a place on a page is in the window. Pages count from 1. */
export const onScreen = (page: Page, number: number, x: number, y: number) =>
  page.evaluate(
    ([sceneX, sceneY]) => {
      const { scrollX, scrollY, zoom, offsetLeft, offsetTop } = window.__excalidraw.getAppState();
      return { x: (sceneX! + scrollX) * zoom.value + offsetLeft, y: (sceneY! + scrollY) * zoom.value + offsetTop };
    },
    [x - 397, y + (number - 1) * STEP],
  );

/** Scrolls until a page's top is a little below the window's. */
export async function goTo(page: Page, number: number) {
  await page.evaluate((y) => window.__excalidraw.updateScene({ appState: { scrollY: 100 - y } }), (number - 1) * STEP);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** Draws a line with the pen tool, from one place on a page to another. */
export async function stroke(page: Page, number: number, from: [number, number], to: [number, number]) {
  const [a, b] = [await onScreen(page, number, ...from), await onScreen(page, number, ...to)];
  await page.keyboard.press("p");
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

/** What each page's file holds, in order. */
export async function pagesOnDisk(vault: string, name = "Test"): Promise<PageFile[]> {
  const path = `${name}.folio`;
  const reader = new Vault(vault, "reader");
  const { pages } = await reader.open(path);
  return Promise.all(
    pages.map(async ({ id }) => {
      const text = await readFile(join(vault, path, "pages", `${id}.json`), "utf8").catch(() => null);
      return text ? JSON.parse(text) : (await reader.readPage(path, id)).page; // a PDF's page that nobody changed
    }),
  );
}
export const live = (page: PageFile) => page.elements.filter((element) => !element.isDeleted);
