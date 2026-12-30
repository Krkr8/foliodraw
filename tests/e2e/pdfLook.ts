import { expect, type Page } from "@playwright/test";
import { makePdf, type TestPage } from "../pdfs";

export const UNITS = 96 / 72;
export const A4 = { width: 595 * UNITS, height: 842 * UNITS };
export const pdf = async (pages: TestPage[], sizes = pages.map(() => A4)) => ({ bytes: await makePdf(pages), sizes });

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where the red square of the page at this place on the canvas is, in device pixels, or null if it can't be seen. */
export const redSquare = (page: Page, number = 1) => square(page, number, "red");
export const square = (page: Page, number: number, color: "red" | "blue") =>
  page.evaluate(([number, color]): Box | null => {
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
      if (color === "red" ? data[i]! < 200 || data[i + 1]! > 60 : data[i + 2]! < 200 || data[i]! > 60 || data[i + 1]! > 60) continue; // Windows gives letters blue edges, with green in them
      const [x, y] = [(i / 4) % paper.width, Math.floor(i / 4 / paper.width) + from];
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x + 1);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y + 1);
    }
    return box.right < 0 ? null : box;
  }, [number, color] as const);

/** Where the canvas puts a place on a page, in device pixels. */
export const at = (page: Page, number: number, x: number, y: number) =>
  page.evaluate(
    ([number, x, y]) => {
      const { scrollX, scrollY, zoom } = window.__excalidraw.getAppState();
      const slot = (window as any).__slots()[number! - 1];
      const unit = zoom.value * devicePixelRatio;
      return { x: (slot.x + x! + scrollX) * unit, y: (slot.y + y! + scrollY) * unit };
    },
    [number, x, y],
  );

export const look = (page: Page, appState: object) => page.evaluate((appState) => window.__excalidraw.updateScene({ appState: appState as never }), appState);

/** Waits until the square's edges are where the canvas puts them, as sharp as the screen. */
export async function linesUp(page: Page, number: number, place: { x: number; y: number; size: number }, color: "red" | "blue" = "red") {
  // The window may show only a part of it.
  const inside = (value: number, end: number) => Math.min(end, Math.max(0, value));
  await expect(async () => {
    // Again on each try: the app may still be moving the pages to the middle.
    const from = await at(page, number, place.x * UNITS, place.y * UNITS);
    const to = await at(page, number, (place.x + place.size) * UNITS, (place.y + place.size) * UNITS);
    const size = await page.evaluate(() => (({ width, height }) => ({ width, height }))(document.querySelector<HTMLCanvasElement>("canvas.paper")!));
    const expected = { left: inside(from.x, size.width), top: inside(from.y, size.height), right: inside(to.x, size.width), bottom: inside(to.y, size.height) };
    const box = await square(page, number, color);
    expect(box).not.toBeNull();
    for (const side of ["left", "top", "right", "bottom"] as const) expect(Math.abs(box![side] - expected[side]), side).toBeLessThanOrEqual(1.5);
  }).toPass({ timeout: 6000 });
}
