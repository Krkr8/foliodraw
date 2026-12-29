import { expect, test, type Page } from "@playwright/test";
import { launchApp, tempDir } from "./app";
import { STEP } from "./pages";

const MM = 96 / 25.4;

/** The dark runs along a line of pixels on one of the canvases, as [center, thickness] in device pixels. */
const runs = (page: Page, canvas: "paper" | "static", from: { x: number; y: number }, along: "x" | "y") =>
  page.evaluate(
    ({ canvas, from, along }) => {
      const element = document.querySelector<HTMLCanvasElement>(canvas === "paper" ? "canvas.paper" : "canvas.excalidraw__canvas.static")!;
      const scale = element.width / element.clientWidth;
      const [x, y] = [Math.round(from.x * scale), Math.round(from.y * scale)];
      const size = along === "x" ? element.width - x : element.height - y;
      const { data } = element.getContext("2d")!.getImageData(x, y, along === "x" ? size : 1, along === "x" ? 1 : size);
      const found: [number, number][] = [];
      let start = -1;
      for (let i = 0; i <= size; i++) {
        const marked = i < size && (canvas === "paper" ? data[i * 4]! < 0xf0 : data[i * 4 + 3]! > 20);
        if (marked && start < 0) start = i;
        if (!marked && start >= 0) {
          found.push([(start + i - 1) / 2 + (along === "x" ? x : y), i - start]);
          start = -1;
        }
      }
      return found;
    },
    { canvas, from, along },
  );
const look = (page: Page, appState: object) =>
  page.evaluate(async (appState) => {
    window.__excalidraw.updateScene({ appState: appState as never });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, appState);
const toWindow = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const { scrollX, scrollY, zoom } = window.__excalidraw.getAppState();
      return { x: (x! + scrollX) * zoom.value, y: (y! + scrollY) * zoom.value };
    },
    [x - 397, y],
  );

for (const zoom of [1, 2.5, 0.4])
  test(`writing stays on the grid at ${zoom * 100}%`, async () => {
    const { page, close } = await launchApp({ notebook: 3 });
    // A line exactly on the 20th grid line of page 1.
    const y = 20 * 5 * MM;
    await page.evaluate((y) => {
      const line = { id: "line", type: "line", x: -300, y, width: 600, height: 0, points: [[0, 0], [600, 0]], angle: 0, strokeColor: "#000000", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, startBinding: null, endBinding: null, lastCommittedPoint: null, startArrowhead: null, endArrowhead: null };
      window.__excalidraw.updateScene({ elements: [line] as never });
    }, y);
    for (const part of [0, 0.3, 0.5, 0.77]) {
      await look(page, { zoom: { value: zoom }, scrollX: 400 / zoom + part, scrollY: 300 / zoom - y + part });
      const at = await toWindow(page, 397 + 4, 20);
      const [[drawn]] = (await runs(page, "static", { x: at.x, y: 0 }, "y")) as [[number, number]];
      const lines = await runs(page, "paper", { x: at.x, y: Math.max(0, at.y) }, "y");
      const nearest = Math.min(...lines.map(([center]) => Math.abs(center - drawn)));
      expect(nearest).toBeLessThanOrEqual(1);
      expect(new Set(lines.slice(0, 8).map(([, thickness]) => thickness)).size).toBe(1);
    }
    await close();
  });

test("the margin line changes sides, and nothing else moves", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 2 });
  await look(page, { zoom: { value: 1 }, scrollX: 420, scrollY: 100 });
  /** The middle of the margin line. */
  const margin = async () => {
    const y = await toWindow(page, 0, 12 * 5 * MM + 8); // between two lines
    const start = await toWindow(page, 3, 0);
    // The margin line is red: less blue than the grid.
    return page.evaluate(
      ({ x, y }) => {
        const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
        const scale = paper.width / paper.clientWidth;
        const { data } = paper.getContext("2d")!.getImageData(Math.round(x * scale), Math.round(y * scale), Math.round(780 * scale), 1);
        const at: number[] = [];
        for (let i = 0; i < data.length / 4; i++) if (data[i * 4]! - data[i * 4 + 2]! > 30) at.push(i / scale + 3);
        return at.reduce((sum, x) => sum + x, 0) / at.length;
      },
      { x: start.x, y: y.y },
    );
  };
  const grid = async () => runs(page, "paper", { x: 30, y: (await toWindow(page, 0, 12 * 5 * MM + 8)).y }, "x");
  const before = await grid();
  expect(Math.abs((await margin()) - 25 * MM)).toBeLessThan(1.5);
  await page.evaluate(() => window.folio.vault.changeNotebook("Test.folio", { side: "right" }));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect.poll(async () => Math.abs((await margin()) - (794 - 25 * MM))).toBeLessThan(1.5);
  expect((await grid()).map(([center]) => Math.round(center))).toEqual(before.map(([center]) => Math.round(center)));
  await close();
});

test("each page can have its own paper, and the dark theme darkens it", async () => {
  const { page, close } = await launchApp({ notebook: 2 });
  await page.evaluate(async () => {
    const { vault } = window.folio;
    const { pages } = await vault.open("Test.folio");
    await vault.changePage("Test.folio", pages[1]!.id, { paper: "blank" });
    dispatchEvent(new Event("focus"));
  });
  const linesOn = async (number: number) => {
    await look(page, { zoom: { value: 1 }, scrollX: 420, scrollY: 100 - (number - 1) * STEP });
    const { x } = await toWindow(page, 300, 0);
    return (await runs(page, "paper", { x, y: 110 }, "y")).length;
  };
  await expect.poll(() => linesOn(2)).toBe(0);
  expect(await linesOn(1)).toBeGreaterThan(20);
  const { x, y } = await toWindow(page, 300, 12 * 5 * MM);
  const brightness = async () => {
    const box = (await page.locator("canvas.paper").boundingBox())!;
    const shot = await page.screenshot({ clip: { x: box.x + x, y: box.y + y - 9, width: 1, height: 18 } });
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
      const values = Array.from({ length: pixels.length / 4 }, (_, i) => (pixels[i * 4]! + pixels[i * 4 + 1]! + pixels[i * 4 + 2]!) / 3);
      return { paper: values.sort((a, b) => a - b)[values.length >> 1]!, contrast: values.at(-1)! - values[0]! };
    }, shot.toString("base64"));
  };
  const light = await brightness();
  expect(light.paper).toBeGreaterThan(250);
  expect(light.contrast).toBeGreaterThan(20);
  await page.keyboard.press("Alt+Shift+D");
  await expect.poll(async () => (await brightness()).paper).toBeLessThan(40);
  expect((await brightness()).contrast).toBeGreaterThan(12);
  await close();
});
