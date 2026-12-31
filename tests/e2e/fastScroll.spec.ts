import { expect, test, type Page } from "@playwright/test";
import type { Slot } from "../../src/shared/strip";
import { longNotebook } from "./longNotebook";
import { goTo, live, onScreen, pagesOnDisk, STEP } from "./pages";

declare global {
  interface Window {
    __slots(): readonly Slot[];
  }
}

const open = async (page: Page, pages: number, shapes: number) => {
  await page.getByRole("treeitem", { name: "Long" }).click();
  await expect(page.getByRole("toolbar", { name: "Pages" })).toHaveAttribute("data-page", `1 / ${pages}`);
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getSceneElements().length)).toBeGreaterThanOrEqual(shapes);
};

/**
 * Scrolls five pages a second (fewer if the computer has too much to do) until a page's top is a little below the window's, and says for every frame which
 * page was in the middle, whether its real strokes were there, and how much ink its picture showed.
 */
const race = (page: Page, to: number) =>
  page.evaluate(
    async ([to, STEP]) => {
      const api = window.__excalidraw;
      const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
      const from = api.getAppState().scrollY;
      const target = 100 - (to! - 1) * STEP!;
      const speed = Math.sign(target - from) * 5 * STEP!;
      const frames: { page: number; isReal: boolean; ink: number }[] = [];
      let scrollY = from;
      let last = await new Promise<number>(requestAnimationFrame);
      for (let done = false; !done; ) {
        const now = await new Promise<number>(requestAnimationFrame);
        scrollY += (Math.min(50, now - last) / 1000) * speed;
        last = now;
        done = speed > 0 ? scrollY >= target : scrollY <= target;
        api.updateScene({ appState: { scrollY: done ? target : scrollY } });
        const { height, zoom, scrollY: top } = api.getAppState();
        const middle = height / 2 / zoom.value - top;
        const page = window.__slots().findIndex((slot) => middle < slot.y + slot.height + 24);
        const { id, y, height: tall } = window.__slots()[page]!;
        // What the window shows of that page. Lines on the paper are much lighter than ink.
        const scale = paper.height / height;
        const first = Math.max(0, Math.round((y + top) * zoom.value * scale));
        const end = Math.min(paper.height, Math.round((y + tall + top) * zoom.value * scale));
        const { data } = paper.getContext("2d")!.getImageData(0, first, paper.width, end - first);
        let ink = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i]! < 110 && data[i + 1]! < 110 && data[i + 2]! < 110) ink++;
        frames.push({ page: page + 1, isReal: api.getSceneElements().some((element) => element.id.startsWith(id)), ink });
      }
      return frames;
    },
    [to, STEP],
  );

/** Where there's ink on a canvas in the window: its edges and how many pixels. */
const inkOn = (page: Page, canvas: "paper" | "static") =>
  page.evaluate((canvas) => {
    const element = document.querySelector<HTMLCanvasElement>(`canvas.${canvas}`)!;
    const { data, width } = element.getContext("2d")!.getImageData(0, 0, element.width, element.height);
    let [left, top, right, bottom, count] = [Infinity, Infinity, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 128 || data[i]! > 110 || data[i + 1]! > 110 || data[i + 2]! > 110) continue;
      const [x, y] = [(i / 4) % width, Math.floor(i / 4 / width)];
      [left, top, right, bottom, count] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y), count + 1];
    }
    return { left, top, right, bottom, count };
  }, canvas);

test("racing through full pages shows what's written on them, and the real strokes come when it ends", async () => {
  const { page, close } = await longNotebook(40, 400);
  await open(page, 40, 400);
  const frames = await race(page, 20);

  const passed = frames.filter(({ page }) => page > 4 && page < 20);
  // Nobody passes an empty page, and Excalidraw doesn't have to prepare every one.
  expect(passed.filter(({ isReal, ink }) => !isReal && !ink)).toEqual([]);
  expect(passed.filter(({ isReal }) => isReal).length).toBeLessThan(passed.length / 4);

  // At the end, the picture is exactly where the strokes will be.
  const picture = await inkOn(page, "paper");
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getSceneElements().some(({ id }) => id.startsWith(window.__slots()[19]!.id)))).toBe(true);
  await expect.poll(async () => (await inkOn(page, "paper")).count).toBe(0);
  const real = await inkOn(page, "static");
  expect(picture.count).toBeGreaterThan(1000);
  for (const edge of ["left", "top", "right", "bottom"] as const) expect(Math.abs(picture[edge] - real[edge])).toBeLessThanOrEqual(1);
  expect(picture.count / real.count).toBeGreaterThan(0.8);
  expect(picture.count / real.count).toBeLessThan(1.25);
  await close();
});

test("the pen can write as soon as it touches the page, even while it's racing past", async () => {
  const { folder, page, close } = await longNotebook(40, 400);
  await open(page, 40, 400);
  await page.keyboard.press("p");
  await race(page, 20);
  const [from, to] = [await onScreen(page, 20, 300, 300), await onScreen(page, 20, 500, 330)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => (await pagesOnDisk(folder, "Long")).map((page) => live(page).length).flatMap((count, i) => (count === 400 ? [] : [[i + 1, count]])), { timeout: 10_000 })
    .toEqual([[20, 401]]);
  const written = live((await pagesOnDisk(folder, "Long"))[19]!);
  const stroke = written.find(({ id }) => !/-\d+$/.test(id))!;
  expect([Math.round(stroke.x), Math.round(stroke.y)]).toEqual([300, 300]);
  // On top of what was there, although that came later.
  expect(written.every(({ id, index }) => id === stroke.id || index! < stroke.index!)).toBe(true);
  await close();
});

test("a page that changed a moment ago is shown as it is now", async () => {
  const { page, close } = await longNotebook(40, 400);
  await open(page, 40, 400);
  await page.evaluate(() => {
    const api = window.__excalidraw;
    const { id } = window.__slots()[0]!;
    api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((element) => (element.id.startsWith(id) ? { ...element, isDeleted: true, version: element.version + 1, versionNonce: element.versionNonce + 1 } : element)) });
  });
  // Pages with something to undo stay on the canvas. Undo starts over when pages move.
  await page.evaluate(async () => {
    await window.folio.vault.addPage("Long.folio", window.__slots()[0]!.id);
    dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("toolbar", { name: "Pages" })).toHaveAttribute("data-page", "1 / 41");
  for (const number of [8, 14, 20, 26, 32, 38]) {
    await goTo(page, number);
    await expect.poll(() => page.evaluate((number) => window.__excalidraw.getSceneElements().some(({ id }) => id.startsWith(window.__slots()[number - 1]!.id)), number)).toBe(true);
  }
  const isGone = () => page.evaluate(() => !window.__excalidraw.getSceneElementsIncludingDeleted().some(({ id }) => id.startsWith(window.__slots()[0]!.id)));
  await expect.poll(isGone).toBe(true);
  const frames = await race(page, 1);
  expect(frames.filter(({ page }) => page === 3).some(({ ink }) => ink > 0)).toBe(true);
  const first = frames.filter(({ page }) => page === 1);
  expect(first.length).toBeGreaterThan(0);
  expect(first.filter(({ ink }) => ink)).toEqual([]);
  await close();
});
