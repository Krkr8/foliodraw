import { expect, test, type Page } from "@playwright/test";
import { hostname } from "node:os";
import { launchApp } from "./app";
import { drag, sendPointer } from "./pointer";

const shapes = (page: Page) =>
  page.evaluate(() => window.__excalidraw.getSceneElements().map(({ type, x, width }) => ({ type, x: Math.round(x), width: Math.round(width) })));
const deleted = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElementsIncludingDeleted().filter((e) => e.isDeleted).length);
const tool = (page: Page) => page.evaluate(() => window.__excalidraw.getAppState().activeTool.type);

async function withStroke() {
  const launched = await launchApp();
  const { page } = launched;
  await page.keyboard.press("p");
  await drag(page, [500, 400], [1000, 400]);
  expect(await shapes(page)).toHaveLength(1);
  return launched;
}
/** What's left of the stroke, as [start, end] on the screen. */
const pieces = async (page: Page) => {
  const { offsetLeft, scrollX } = await page.evaluate(() => window.__excalidraw.getAppState());
  return (await shapes(page)).map(({ x, width }) => [Math.round(x + scrollX + offsetLeft), Math.round(x + width + scrollX + offsetLeft)]);
};

test("the eraser takes out only what it touches, as one step to undo", async () => {
  const { page, close } = await withStroke();
  await page.keyboard.press("e");
  // Down, across and back up in one go: many small steps.
  await sendPointer(page, "down", { x: 700, y: 340 });
  for (let y = 350; y <= 460; y += 10) await sendPointer(page, "move", { x: 700, y });
  for (let y = 460; y >= 340; y -= 10) await sendPointer(page, "move", { x: 800, y });
  await sendPointer(page, "up", { x: 800, y: 340 });
  await expect.poll(() => pieces(page)).toEqual([[500, 690], [710, 790], [810, 1000]]);
  expect(await tool(page)).toBe("eraser");
  // In-between steps don't pile up in the file.
  expect(await deleted(page)).toBeLessThanOrEqual(1);

  await page.keyboard.press("Control+z");
  await expect.poll(() => pieces(page)).toEqual([[500, 1000]]);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => pieces(page)).toEqual([[500, 690], [710, 790], [810, 1000]]);
  await close();
});

test("the result is saved", async () => {
  const { page, close } = await withStroke();
  await page.keyboard.press("e");
  await drag(page, [750, 340], [750, 460]);
  await expect.poll(() => pieces(page)).toEqual([[500, 740], [760, 1000]]);
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForFunction(() => window.__excalidraw);
  await expect.poll(async () => (await shapes(page)).map(({ width }) => width)).toEqual([240, 240]);
  await close();
});

test("the side button cuts too, and the pen stays", async () => {
  const { page, close } = await withStroke();
  await drag(page, [750, 340], [750, 460], { button: 2 });
  await expect.poll(() => pieces(page)).toEqual([[500, 740], [760, 1000]]);
  expect(await tool(page)).toBe("freedraw");
  await drag(page, [500, 500], [600, 500]);
  expect(await shapes(page)).toHaveLength(3);
  await close();
});

test("the hold eraser and the mouse cut too", async () => {
  const { page, close } = await withStroke();
  const box = (await page.getByRole("button", { name: "Hold to erase" }).boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, kind: "touch" as const };
  await sendPointer(page, "down", at);
  await expect.poll(() => tool(page)).toBe("eraser");
  await drag(page, [700, 340], [700, 460]);
  await sendPointer(page, "up", at);
  await expect.poll(() => tool(page)).toBe("freedraw");
  await expect.poll(() => pieces(page)).toEqual([[500, 690], [710, 1000]]);
  await page.keyboard.press("e");
  await page.mouse.move(800, 340);
  await page.mouse.down();
  await page.mouse.move(800, 460, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => pieces(page)).toEqual([[500, 690], [710, 790], [810, 1000]]);
  await close();
});

test("only handwriting is erased", async () => {
  const { page, close } = await withStroke();
  await page.keyboard.press("r");
  await page.mouse.move(700, 350);
  await page.mouse.down();
  await page.mouse.move(800, 450, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await page.keyboard.press("e");
  await drag(page, [600, 390], [900, 410]);
  await expect.poll(async () => (await shapes(page)).map(({ type }) => type).sort()).toEqual(["freedraw", "freedraw", "rectangle"]);
  await close();
});

test("with a finger, one erases and two zoom", async () => {
  const { page, close } = await launchApp();
  await page.keyboard.press("p");
  await page.mouse.move(500, 400);
  await page.mouse.down();
  await page.mouse.move(1000, 400, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("e");
  await drag(page, [750, 340], [750, 460], { kind: "touch" });
  await expect.poll(() => pieces(page)).toEqual([[500, 740], [760, 1000]]);
  await sendPointer(page, "down", { x: 700, y: 600, kind: "touch", id: 1 });
  await sendPointer(page, "down", { x: 800, y: 600, kind: "touch", id: 2 });
  await sendPointer(page, "move", { x: 650, y: 600, kind: "touch", id: 1 });
  await sendPointer(page, "move", { x: 850, y: 600, kind: "touch", id: 2 });
  await sendPointer(page, "up", { x: 650, y: 600, kind: "touch", id: 1 });
  await sendPointer(page, "up", { x: 850, y: 600, kind: "touch", id: 2 });
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getAppState().zoom.value)).toBeCloseTo(2, 3);
  expect(await shapes(page)).toHaveLength(2);
  await close();
});

test("the eraser's size and whole strokes are settings", async () => {
  const { page, close } = await withStroke();
  const settings = page.getByRole("button", { name: "Settings" });
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await settings.click();
  await dialog.getByRole("slider", { name: "Eraser size" }).fill("40");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.keyboard.press("e");
  await drag(page, [750, 340], [750, 460]);
  await expect.poll(() => pieces(page)).toEqual([[500, 710], [790, 1000]]);
  await settings.click();
  await dialog.getByRole("checkbox", { name: "Erase only what the eraser touches" }).uncheck();
  await dialog.getByRole("button", { name: "Close" }).click();
  await drag(page, [600, 340], [600, 460]);
  await expect.poll(() => pieces(page)).toEqual([[790, 1000]]);
  await close();
});

test("erasing stays smooth with 1,000 strokes", { tag: "@speed" }, async () => {
  test.skip(process.platform !== "linux" || hostname() !== "Potato", "measured on the maintainer's laptop only");
  const { page, close } = await launchApp();
  await page.evaluate(() => {
    const elements = Array.from({ length: 1000 }, (_, i) => ({
      type: "freedraw", id: `s${i}`, x: (i % 25) * 36, y: Math.floor(i / 25) * 16, width: 30, height: 8, angle: 0,
      strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100,
      groupIds: [], frameId: null, index: null, roundness: null, seed: i, version: 1, versionNonce: i, isDeleted: false, boundElements: null, updated: 1,
      link: null, locked: false, simulatePressure: false, lastCommittedPoint: null,
      points: Array.from({ length: 40 }, (_, k) => [k * 0.75, Math.sin(k / 3) * 4]), pressures: Array.from({ length: 40 }, () => 0.6),
    }));
    window.__excalidraw.updateScene({ elements: elements as never });
    window.__excalidraw.setActiveTool({ type: "eraser" });
    window.__excalidraw.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9 });
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const times: number[] = [];
    let last = performance.now();
    const tick = (now: number) => {
      times.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (window as any).__times = times;
  });
  await sendPointer(page, "down", { x: 400, y: 150 });
  for (let i = 0; i < 150; i++) await sendPointer(page, "move", { x: 400 + Math.abs(((i * 24) % 1400) - 700), y: 150 + i * 3 });
  const times = await page.evaluate(() => (window as any).__times.splice(0) as number[]);
  await sendPointer(page, "up", { x: 400, y: 600 });
  times.sort((a, b) => a - b);
  const median = times[times.length >> 1]!;
  console.log(`median frame while erasing: ${median.toFixed(1)} ms, slowest tenth from ${times[Math.floor(times.length * 0.9)]!.toFixed(1)} ms, ${times.length} frames`);
  expect((await shapes(page)).length).toBeGreaterThan(1000);
  expect(median).toBeLessThanOrEqual(20);
  await close();
});
