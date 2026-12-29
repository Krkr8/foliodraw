import { expect, test, type Page } from "@playwright/test";
import { launchApp } from "./app";
import { drag, sendPointer } from "./pointer";

const strokes = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().length);
const tool = (page: Page) => page.evaluate(() => window.__excalidraw.getAppState().activeTool.type);
const view = (page: Page) =>
  page.evaluate(() => {
    const { scrollX, scrollY, zoom } = window.__excalidraw.getAppState();
    return { x: Math.round(scrollX), y: Math.round(scrollY), zoom: zoom.value };
  });
const setting = (page: Page, changes: object) => page.evaluate((changes) => window.folio.settings.set(changes), changes).then(() => page.reload());

/** A whiteboard with the pen tool and one stroke across the middle. */
async function withStroke(changes?: object) {
  const launched = await launchApp();
  const { page } = launched;
  // Whole strokes: partial erasing has its own tests.
  await setting(page, { partialErase: false, ...changes });
  await page.waitForFunction(() => window.__excalidraw);
  await page.waitForTimeout(200);
  await page.keyboard.press("p");
  await drag(page, [500, 400], [1000, 400]);
  expect(await strokes(page)).toBe(1);
  return launched;
}

test("writes with pressure", async () => {
  const { page, close } = await withStroke();
  const stroke = await page.evaluate(() => {
    const [e] = window.__excalidraw.getSceneElements();
    return e?.type === "freedraw" && { simulated: e.simulatePressure, pressures: e.pressures.length };
  });
  expect(stroke).toMatchObject({ simulated: false });
  await close();
});

for (const [name, options] of [
  ["a side button", { button: 2 }],
  ["the other side button", { button: 1 }],
  ["a side button held with the tip down", { button: 0, buttons: 3 }],
] as const) {
  test(`${name} erases, and the pen comes back`, async () => {
    const { page, close } = await withStroke();
    await drag(page, [750, 340], [750, 460], options);
    expect(await strokes(page)).toBe(0);
    expect(await tool(page)).toBe("freedraw");
    await expect(page.locator(".context-menu")).toHaveCount(0);
    await drag(page, [600, 300], [700, 300]);
    expect(await strokes(page)).toBe(1);
    await close();
  });
}

test("a side button pressed while hovering erases only where the pen touches", async () => {
  const { page, close } = await withStroke();
  await sendPointer(page, "down", { x: 750, y: 340, button: 2, pressure: 0 });
  await sendPointer(page, "move", { x: 750, y: 460, buttons: 2, pressure: 0 });
  await sendPointer(page, "move", { x: 600, y: 460, buttons: 2, pressure: 0 });
  expect(await strokes(page)).toBe(1);
  await sendPointer(page, "down", { x: 600, y: 460, button: 0, buttons: 3 });
  await sendPointer(page, "move", { x: 600, y: 340, buttons: 3 });
  await sendPointer(page, "up", { x: 600, y: 340, button: 0, buttons: 2, pressure: 0 });
  await sendPointer(page, "up", { x: 600, y: 340, button: 2, buttons: 0 });
  await expect.poll(() => strokes(page)).toBe(0);
  expect(await tool(page)).toBe("freedraw");
  await expect(page.locator(".context-menu")).toHaveCount(0);
  await close();
});

test("the side button can be turned off", async () => {
  const { page, close } = await withStroke({ sideButtonErases: false });
  await drag(page, [750, 340], [750, 460], { button: 2 });
  expect(await strokes(page)).toBeGreaterThanOrEqual(1);
  await close();
});

test("the eraser never gets stuck", async () => {
  const { page, close } = await withStroke();
  const start = async () => {
    await sendPointer(page, "down", { x: 700, y: 600, button: 2 });
    await sendPointer(page, "move", { x: 720, y: 620, buttons: 2 });
    await expect.poll(() => tool(page)).toBe("eraser");
  };
  await start();
  await sendPointer(page, "cancel", { x: 720, y: 620 });
  await expect.poll(() => tool(page)).toBe("freedraw");
  await sendPointer(page, "up", { x: 720, y: 620, button: 2 });
  await start();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(() => tool(page)).toBe("freedraw");
  await sendPointer(page, "up", { x: 720, y: 620, button: 2 });
  await drag(page, [600, 300], [700, 300]);
  expect(await strokes(page)).toBe(2);
  await close();
});

test("one finger scrolls and draws nothing while the pen tool is active", async () => {
  const { page, close } = await withStroke();
  await page.waitForTimeout(600); // the hand that wrote is lifted by now
  const before = await view(page);
  await drag(page, [700, 600], [640, 500], { kind: "touch" });
  const after = await view(page);
  expect([after.x - before.x, after.y - before.y]).toEqual([-60, -100]);
  expect(await strokes(page)).toBe(1);
  await close();
});

test("one-finger scrolling can be turned off", async () => {
  const { page, close } = await withStroke({ fingerScrolls: false });
  await page.waitForTimeout(600);
  const before = await view(page);
  await drag(page, [700, 600], [640, 500], { kind: "touch" });
  expect(await view(page)).toEqual(before);
  await close();
});

test("with the selection tool a finger moves shapes, as in Excalidraw", async () => {
  const { page, close } = await withStroke();
  await page.waitForTimeout(600);
  await page.keyboard.press("v");
  const before = await view(page);
  const x = () => page.evaluate(() => window.__excalidraw.getSceneElements()[0]!.x);
  const start = await x();
  await drag(page, [750, 400], [810, 400], { kind: "touch" });
  expect((await x()) - start).toBeCloseTo(60, 0);
  expect(await view(page)).toEqual(before);
  await close();
});

test("a hand resting on the screen while writing doesn't scroll", async () => {
  const { page, close } = await withStroke();
  const before = await view(page);
  await sendPointer(page, "down", { x: 600, y: 300 });
  await sendPointer(page, "down", { x: 750, y: 650, kind: "touch" });
  for (let i = 1; i <= 5; i++) {
    await sendPointer(page, "move", { x: 600 + i * 20, y: 300 });
    await sendPointer(page, "move", { x: 750 + i * 20, y: 650, kind: "touch" });
  }
  await sendPointer(page, "up", { x: 700, y: 300 });
  await sendPointer(page, "move", { x: 900, y: 700, kind: "touch" });
  await sendPointer(page, "up", { x: 900, y: 700, kind: "touch" });
  expect(await view(page)).toEqual(before);
  expect(await strokes(page)).toBe(2);
  await close();
});

test("a hand that lands before the pen doesn't stop it from writing", async () => {
  const { page, close } = await withStroke();
  await page.waitForTimeout(600);
  const before = await view(page);
  await sendPointer(page, "down", { x: 750, y: 650, kind: "touch", id: 1 });
  await sendPointer(page, "down", { x: 800, y: 680, kind: "touch", id: 2 });
  await sendPointer(page, "down", { x: 600, y: 300 });
  for (let i = 1; i <= 5; i++) {
    await sendPointer(page, "move", { x: 600 + i * 20, y: 300 });
    await sendPointer(page, "move", { x: 750 + i * 20, y: 650, kind: "touch", id: 1 });
  }
  await sendPointer(page, "up", { x: 700, y: 300 });
  await sendPointer(page, "up", { x: 850, y: 650, kind: "touch", id: 1 });
  await sendPointer(page, "up", { x: 800, y: 680, kind: "touch", id: 2 });
  expect(await strokes(page)).toBe(2);
  const width = await page.evaluate(() => window.__excalidraw.getSceneElements()[1]!.width);
  expect(width).toBeCloseTo(100, 0);
  expect(await view(page)).toEqual(before);
  await close();
});

test("a pen is remembered, so the hand never draws on the next whiteboard", async () => {
  const { page, close } = await withStroke();
  await page.reload();
  await page.waitForFunction(() => window.__excalidraw);
  await page.waitForTimeout(200);
  await page.keyboard.press("p");
  const count = await strokes(page);
  await drag(page, [700, 600], [640, 500], { kind: "touch" });
  expect(await strokes(page)).toBe(count);
  await close();
});

test("two fingers zoom around the point between them", async () => {
  const { page, close } = await withStroke();
  await page.waitForTimeout(600);
  await sendPointer(page, "down", { x: 700, y: 500, kind: "touch", id: 1 });
  await sendPointer(page, "down", { x: 800, y: 500, kind: "touch", id: 2 });
  for (let i = 1; i <= 10; i++) {
    await sendPointer(page, "move", { x: 700 - i * 10, y: 500, kind: "touch", id: 1 });
    await sendPointer(page, "move", { x: 800 + i * 10, y: 500, kind: "touch", id: 2 });
  }
  await sendPointer(page, "up", { x: 600, y: 500, kind: "touch", id: 1 });
  await sendPointer(page, "up", { x: 900, y: 500, kind: "touch", id: 2 });
  const after = await page.evaluate(() => {
    const { scrollX, zoom, offsetLeft } = window.__excalidraw.getAppState();
    return { zoom: zoom.value, middle: (750 - offsetLeft) / zoom.value - scrollX, offsetLeft };
  });
  expect(after.zoom).toBeCloseTo(3, 5);
  expect(after.middle).toBeCloseTo(750 - after.offsetLeft, 3);
  expect(await strokes(page)).toBe(1);
  await close();
});

test("holding the on-screen eraser erases until it's let go", async () => {
  const { page, close } = await withStroke();
  const box = (await page.getByRole("button", { name: "Hold to erase" }).boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, kind: "touch" as const };
  await sendPointer(page, "down", at);
  await expect.poll(() => tool(page)).toBe("eraser");
  await drag(page, [750, 340], [750, 460]);
  expect(await strokes(page)).toBe(0);
  await sendPointer(page, "up", at);
  await expect.poll(() => tool(page)).toBe("freedraw");
  await close();
});

test("settings change how the pen works, right away", async () => {
  const { page, close } = await withStroke();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("checkbox", { name: "Side button erases" }).uncheck();
  await dialog.getByRole("radio", { name: "Left" }).check();
  await dialog.getByRole("button", { name: "Close" }).click();
  await drag(page, [750, 340], [750, 460], { button: 2 });
  expect(await strokes(page)).toBeGreaterThanOrEqual(1);
  const box = (await page.getByRole("button", { name: "Hold to erase" }).boundingBox())!;
  const editor = (await page.locator(".editor").boundingBox())!;
  expect(box.x - editor.x).toBeLessThan(100);
  expect(await page.evaluate(() => window.folio.settings.get())).toMatchObject({ sideButtonErases: false, eraserSide: "left" });
  await close();
});
