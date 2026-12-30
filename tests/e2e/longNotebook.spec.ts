import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { createNotebook, launchApp, tempDir } from "./app";
import { goTo, live, pagesOnDisk, STEP, stroke } from "./pages";
import { cleanUp, isMeasured, measureFrames, memoryOf, openingTime, scrollThrough, writeLines } from "./speed";

/** Lines of handwriting: 20 short strokes in each line. */
function strokes(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const points = Array.from({ length: 20 }, (_, k) => [+(k * 1.13 + Math.sin(k + i) * 2).toFixed(4), +(Math.sin(k / 2 + i) * 9).toFixed(4)]);
    return {
      ...{ id: `PAGE-${i}`, type: "freedraw", x: 110 + (i % 20) * 32, y: 60 + Math.floor(i / 20) * 40, width: 24, height: 18, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent" },
      ...{ fillStyle: "solid", strokeWidth: 0.5, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: `a${String(i).padStart(4, "1")}V`, roundness: null, seed: i + 1 },
      ...{ version: 3, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, simulatePressure: false, lastCommittedPoint: null },
      ...{ points, pressures: points.map((_, k) => +(0.4 + Math.sin(k) / 5).toFixed(4)) },
    };
  });
}

async function longNotebook(count: number, strokesOnEach: number) {
  const [folder, userData] = [await tempDir(), await tempDir()];
  const vault = new Vault(folder, "test-device");
  const path = await createNotebook(vault, "Long", count);
  const { pages } = await vault.open(path);
  await vault.idle();
  const elements = JSON.stringify(strokes(strokesOnEach));
  for (const { id } of pages) {
    const file = join(folder, path, "pages", `${id}.json`);
    const page = await readFile(file, "utf8");
    await writeFile(file, page.replace(/"elements":\s*\[\]/, () => `"elements":${elements.replaceAll("PAGE", id)}`));
  }
  await vault.createDocument("", "Short");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault: folder, recent: ["Short.folio"] }));
  return { folder, ...(await launchApp({ userData })) };
}

test("a notebook with 300 full pages opens quickly and stays smooth", { tag: "@speed" }, async () => {
  test.skip(!isMeasured, "measured on the maintainer's laptop only");
  test.setTimeout(90_000);
  const { app, page, close } = await longNotebook(300, 500);

  const opening = await openingTime(page, "Long", 300, 500);
  console.log(`opening: ${opening.toFixed(0)} ms`);

  await page.waitForTimeout(500);
  let stop = await measureFrames(page);
  await scrollThrough(page, 40);
  const scrolling = await stop("scrolling through 40 pages");

  await page.getByRole("toolbar", { name: "Pages" }).getByRole("textbox").fill("150");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("toolbar", { name: "Pages" })).toHaveAttribute("data-page", "150 / 300");
  await page.waitForTimeout(1000);
  const before = await page.evaluate(() => window.__excalidraw.getSceneElements().length);
  await page.evaluate(() => window.__excalidraw.setActiveTool({ type: "freedraw" }));
  stop = await measureFrames(page);
  await writeLines(page);
  const drawing = await stop("drawing on page 150");
  expect(await page.evaluate(() => window.__excalidraw.getSceneElements().length)).toBe(before + 4);

  const peak = await memoryOf(app);
  await cleanUp(page);
  const memory = await memoryOf(app);
  console.log(`memory: ${peak.toFixed(0)} MB while working, ${memory.toFixed(0)} MB after cleaning up`);

  expect(opening).toBeLessThan(1000);
  expect(scrolling).toBeLessThanOrEqual(20);
  expect(drawing).toBeLessThanOrEqual(20);
  expect(memory).toBeLessThan(700);
  expect(peak).toBeLessThan(1300);
  await close();
});

test("after a long way, everything still works", async () => {
  const { folder, page, close } = await longNotebook(60, 300);
  await page.getByRole("treeitem", { name: "Long" }).click();
  const bar = page.getByRole("toolbar", { name: "Pages" });
  await expect(bar).toHaveAttribute("data-page", "1 / 60");
  await page.keyboard.press("p");
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { theme: "dark", currentItemStrokeColor: "#e03131" } }));
  // Far enough that Excalidraw is made to forget the first pages.
  for (let number = 1; number <= 58; number += 3) {
    await goTo(page, number);
    await expect.poll(() => page.evaluate((x) => window.__excalidraw.getSceneElements().some((e) => Math.abs(e.y - x) < 1123), (number - 1) * STEP)).toBe(true);
  }
  const { count, state } = await page.evaluate(() => {
    const { activeTool, theme, currentItemStrokeColor, zoom } = window.__excalidraw.getAppState();
    return { count: window.__excalidraw.getSceneElements().length, state: { tool: activeTool.type, theme, currentItemStrokeColor, zoom: zoom.value } };
  });
  expect(state).toEqual({ tool: "freedraw", theme: "dark", currentItemStrokeColor: "#e03131", zoom: 1 });

  const shapes = () => page.evaluate(() => window.__excalidraw.getSceneElements().length);
  await stroke(page, 58, [100, 500], [400, 500]);
  await expect.poll(shapes).toBe(count + 1);
  await page.keyboard.press("Control+z");
  await expect.poll(shapes).toBe(count);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(shapes).toBe(count + 1);
  await close();
  const pages = await pagesOnDisk(folder, "Long");
  expect(pages.map((page) => live(page).length)).toEqual(pages.map((_, i) => (i === 57 ? 301 : 300)));
});
