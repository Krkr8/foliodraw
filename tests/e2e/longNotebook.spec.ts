import { expect, test } from "@playwright/test";
import { longNotebook } from "./longNotebook";
import { goTo, live, pagesOnDisk, STEP, stroke } from "./pages";
import { cleanUp, isMeasured, measureFrames, memoryOf, openingTime, scrollThrough, writeLines } from "./speed";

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
  await page.waitForTimeout(3000); // until the pictures' worker is gone
  await cleanUp(page);
  const memory = await memoryOf(app);
  console.log(`memory: ${peak.toFixed(0)} MB while working, ${memory.toFixed(0)} MB at rest`);

  expect(opening).toBeLessThan(1000);
  expect(scrolling).toBeLessThanOrEqual(20);
  expect(drawing).toBeLessThanOrEqual(20);
  expect(memory).toBeLessThan(600);
  expect(peak).toBeLessThan(900);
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
