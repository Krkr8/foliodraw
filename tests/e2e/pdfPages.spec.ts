import { expect, test, type Page } from "@playwright/test";
import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { makeJapanesePdf, makePdf, type TestPage } from "../pdfs";
import { launchApp, tempDir } from "./app";
import { live, pagesOnDisk, stroke } from "./pages";

const UNITS = 96 / 72;
const A4 = { width: 595 * UNITS, height: 842 * UNITS };
const pdf = async (pages: TestPage[], sizes = pages.map(() => A4)) => ({ bytes: await makePdf(pages), sizes });

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where the red square of the page at this place on the canvas is, in device pixels, or null if it can't be seen. */
const redSquare = (page: Page, number = 1) =>
  page.evaluate((number): Box | null => {
    const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
    const { scrollY, zoom } = window.__excalidraw.getAppState();
    const slot = (window as any).__slots()[number - 1];
    const unit = zoom.value * devicePixelRatio;
    const from = Math.max(0, Math.round((slot.y + scrollY) * unit));
    const to = Math.min(paper.height, Math.round((slot.y + slot.height + scrollY) * unit));
    if (to <= from) return null;
    const { data } = paper.getContext("2d")!.getImageData(0, from, paper.width, to - from);
    const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! < 200 || data[i + 1]! > 60) continue;
      const [x, y] = [(i / 4) % paper.width, Math.floor(i / 4 / paper.width) + from];
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x + 1);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y + 1);
    }
    return box.right < 0 ? null : box;
  }, number);

/** Where the canvas puts a place on a page, in device pixels. */
const at = (page: Page, number: number, x: number, y: number) =>
  page.evaluate(
    ([number, x, y]) => {
      const { scrollX, scrollY, zoom } = window.__excalidraw.getAppState();
      const slot = (window as any).__slots()[number! - 1];
      const unit = zoom.value * devicePixelRatio;
      return { x: (slot.x + x! + scrollX) * unit, y: (slot.y + y! + scrollY) * unit };
    },
    [number, x, y],
  );

const look = (page: Page, appState: object) => page.evaluate((appState) => window.__excalidraw.updateScene({ appState: appState as never }), appState);

/** Waits until the square's edges are where the canvas puts them, as sharp as the screen. */
async function linesUp(page: Page, number: number, square: { x: number; y: number; size: number }) {
  const from = await at(page, number, square.x * UNITS, square.y * UNITS);
  const to = await at(page, number, (square.x + square.size) * UNITS, (square.y + square.size) * UNITS);
  // The window may show only a part of it.
  const size = await page.evaluate(() => (({ width, height }) => ({ width, height }))(document.querySelector<HTMLCanvasElement>("canvas.paper")!));
  const inside = (value: number, end: number) => Math.min(end, Math.max(0, value));
  const expected = { left: inside(from.x, size.width), top: inside(from.y, size.height), right: inside(to.x, size.width), bottom: inside(to.y, size.height) };
  await expect(async () => {
    const box = await redSquare(page, number);
    expect(box).not.toBeNull();
    for (const side of ["left", "top", "right", "bottom"] as const) expect(Math.abs(box![side] - expected[side]), side).toBeLessThanOrEqual(1.5);
  }).toPass({ timeout: 6000 });
}
/** On a page nobody turned, in points from the top left. */
const SQUARE = { x: 50, y: 100, size: 100 };

for (const zoom of [0.4, 1, 2.5, 6])
  test(`the PDF's pages line up with the writing at ${zoom * 100}%`, async () => {
    const { page, close } = await launchApp({ pdf: await pdf([{}, {}]) });
    for (const part of [0, 0.37, 0.71]) {
      const [x, y] = [-A4.width / 2 + 40 * UNITS, 90 * UNITS];
      await look(page, { zoom: { value: zoom }, scrollX: 20 / zoom - x + part, scrollY: 100 / zoom - y + part });
      await linesUp(page, 1, SQUARE);
    }
    await close();
  });

test("turned and cropped pages are shown as in a PDF reader", async () => {
  const pages: TestPage[] = [{ turned: 90 }, { crop: [40, 600, 300, 200] }, { crop: [40, 600, 300, 200], turned: 180 }];
  const sizes = [
    { width: A4.height, height: A4.width },
    { width: 300 * UNITS, height: 200 * UNITS },
    { width: 300 * UNITS, height: 200 * UNITS },
  ];
  const { page, close } = await launchApp({ pdf: await pdf(pages, sizes) });
  await look(page, { zoom: { value: 0.5 }, scrollY: 200 });
  // Turned clockwise, its left edge is at the top.
  await linesUp(page, 1, { x: 842 - 200, y: 50, size: 100 });
  // The part that's shown starts 40 points from the left and 42 from the top.
  await linesUp(page, 2, { x: 10, y: 58, size: 100 });
  await linesUp(page, 3, { x: 300 - 110, y: 200 - 158, size: 100 });
  await close();
});

test("pages are as sharp as the screen, also far zoomed in", async () => {
  const { page, close } = await launchApp({ pdf: await pdf([{}]) });
  for (const zoom of [1, 2, 8]) {
    await look(page, { zoom: { value: zoom }, scrollX: 200 / zoom + A4.width / 2 - 50 * UNITS, scrollY: 200 / zoom - 100 * UNITS });
    /** How many pixels the square's top edge takes from white to red. */
    const blur = async () => {
      const { x, y } = await at(page, 1, 100 * UNITS, 100 * UNITS);
      return page.evaluate(
        ([x, y]) => {
          const { data } = document.querySelector<HTMLCanvasElement>("canvas.paper")!.getContext("2d")!.getImageData(Math.round(x!), Math.round(y!) - 20, 1, 40);
          const greens = Array.from({ length: 40 }, (_, i) => data[i * 4 + 1]!);
          return greens[0] === 255 && greens[39] === 0 ? greens.filter((green) => green > 0 && green < 255).length : 99;
        },
        [x, y],
      );
    };
    await expect.poll(blur, { timeout: 6000, message: `at ${zoom * 100}%` }).toBeLessThanOrEqual(1);
  }
  await close();
});

test("zooming never shows a white page", async () => {
  const { page, close } = await launchApp({ pdf: await pdf([{}, {}]) });
  await look(page, { zoom: { value: 1 }, scrollX: 400, scrollY: 100 });
  await linesUp(page, 1, SQUARE);
  const white = await page.evaluate(async () => {
    const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
    const middle = { x: -((595 * 96) / 72) / 2 + (100 * 96) / 72, y: (150 * 96) / 72 };
    let white = 0;
    const start = performance.now();
    for (let frame = 0; performance.now() - start < 1500; frame++) {
      const zoom = 1 + Math.min(4, frame / 12);
      window.__excalidraw.updateScene({ appState: { zoom: { value: zoom as never }, scrollX: 300 / zoom - middle.x, scrollY: 300 / zoom - middle.y } });
      await new Promise(requestAnimationFrame);
      const { scrollX, scrollY, zoom: now } = window.__excalidraw.getAppState();
      const [x, y] = [(middle.x + scrollX) * now.value * devicePixelRatio, (middle.y + scrollY) * now.value * devicePixelRatio];
      const [red, green] = paper.getContext("2d")!.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      if (red! < 200 || green! > 60) white++;
    }
    return white;
  });
  expect(white).toBe(0);
  await linesUp(page, 1, SQUARE);
  await close();
});

test("every page shows up while turning through a long file, also after a rename", async () => {
  const pages = Array.from({ length: 60 }, () => ({}));
  const { page, close } = await launchApp({ pdf: await pdf(pages) });
  await page.getByRole("treeitem", { name: "Test" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.keyboard.type("Other");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: "Other" })).toBeVisible();
  for (const number of [1, 2, 3, 31, 60]) {
    await page.getByRole("textbox", { name: "Page" }).fill(String(number));
    await page.keyboard.press("Enter");
    await expect.poll(() => redSquare(page, number), { timeout: 6000 }).not.toBeNull();
  }
  await close();
});

test("a page that can't be shown says so, can be written on, and comes back", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, pdf: await pdf([{}]) });
  await expect.poll(() => redSquare(page)).not.toBeNull();
  const assets = join(vault, "Test.folio", "assets");
  const [name] = await readdir(assets);
  await rename(join(assets, name!), join(vault, "away.pdf"));
  await page.reload();
  await expect(page.getByRole("status", { name: "Recovered" })).toContainText("The PDF can't be read");
  await stroke(page, 1, [200, 300], [500, 400]);
  await expect.poll(async () => live((await pagesOnDisk(vault))[0]!).length).toBe(1);
  await rename(join(vault, "away.pdf"), join(assets, name!));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect.poll(() => redSquare(page)).not.toBeNull();
  await close();
});

test("Japanese text shows without its font in the file, and without internet", async () => {
  const { page, close } = await launchApp({ pdf: { bytes: makeJapanesePdf("日本語"), sizes: [A4] } });
  await look(page, { zoom: { value: 1 } });
  /** How much ink each of the three letters has. */
  const ink = async () => {
    const [from, to] = [await at(page, 1, 60 * UNITS, (842 - 660) * UNITS), await at(page, 1, 240 * UNITS, (842 - 585) * UNITS)];
    return page.evaluate(
      ([from, to]) => {
        const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
        const [width, height] = [Math.round(to!.x - from!.x), Math.round(to!.y - from!.y)];
        const { data } = paper.getContext("2d")!.getImageData(Math.round(from!.x), Math.round(from!.y), width, height);
        const ink = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) ink[Math.min(2, Math.floor((((i / 4) % width) / width) * 3))]!++;
        return ink;
      },
      [from, to],
    );
  };
  await expect.poll(async () => Math.min(...(await ink()))).toBeGreaterThan(150);
  // Three different letters, not three empty boxes.
  expect(new Set(await ink()).size).toBe(3);
  await close();
});
