import { expect, it } from "vitest";
import { keepInReach, scrollTo, startAt, viewOf } from "../../src/renderer/notebook/look";
import { layout, slotAt } from "../../src/shared/strip";
import type { PageHead } from "../../src/shared/types";

const head = (id: string): PageHead => ({ format: 1, id, docId: "d", position: { v: id, n: 1, d: "a" }, deleted: { v: false, n: 1, d: "a" } });
const slots = layout(["1", "2", "3"].map(head));
const window = { width: 1200, height: 800, zoom: 1 };

it("starts with the page centered below the toolbar", () => {
  const { scrollX, scrollY, zoom } = startAt(slots, null, window);
  expect(zoom).toBe(1);
  expect(scrollX).toBe(600); // x = 0 is the middle of the pages
  expect(scrollY).toBeGreaterThan(60);
  expect(startAt(slots, null, { ...window, width: 500 }).zoom).toBeCloseTo((500 - 32) / 794);
});

it("comes back to the page and place last seen", () => {
  const place = { pageId: "2", y: 300, zoom: 1.5 };
  expect(startAt(slots, place, window)).toMatchObject({ scrollY: -(1147 + 300), zoom: 1.5, scrollX: 400 });
  // A page that's gone since: from the start.
  expect(startAt(slots, { ...place, pageId: "9" }, window).scrollY).toBeGreaterThan(0);
});

it("never lets the pages get out of reach", () => {
  const at = (scrollX: number, scrollY: number, zoom = 1) => keepInReach(slots, { ...window, zoom, scrollX, scrollY });
  expect(at(600, -500)).toEqual({ scrollX: 600, scrollY: -500 });
  expect(at(5000, 0).scrollX).toBeLessThanOrEqual(1200 - 397);
  expect(at(-5000, 0).scrollX).toBeGreaterThanOrEqual(397);
  expect(at(600, 9999).scrollY).toBeLessThan(200);
  expect(-at(600, -99999).scrollY).toBeLessThan(3 * 1147);
  // Zoomed in, both edges can be reached.
  expect(at(5000, 0, 3).scrollX * 3).toBeGreaterThanOrEqual(397 * 3);
  expect(1200 - at(-5000, 0, 3).scrollX * 3).toBeGreaterThanOrEqual(397 * 3);
});

it("shows every page in the middle, also when zoomed out", () => {
  for (const zoom of [0.2, 0.4, 1, 3])
    for (const slot of slots) {
      const scrollX = 600 / zoom;
      const look = { ...window, zoom, ...keepInReach(slots, { ...window, zoom, scrollX, scrollY: scrollTo(slot, { ...window, zoom }) }) };
      const { top, bottom } = viewOf(look);
      expect(slotAt(slots, (top + bottom) / 2).id, `${zoom}`).toBe(slot.id);
    }
});
