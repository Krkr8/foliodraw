import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { PageHead, PageSize } from "./types";

/** Where a page is on the canvas. A notebook's pages are below each other, centered on x = 0. */
export interface Slot extends PageSize {
  id: string;
  x: number;
  y: number;
}

export const A4: PageSize = { width: 794, height: 1123 };
export const PAGE_GAP = 24;

export function layout(pages: readonly PageHead[]): Slot[] {
  let y = 0;
  return pages.map(({ id, size }) => {
    const { width, height } = size?.v ?? A4;
    const slot = { id, x: -width / 2, y, width, height };
    y += height + PAGE_GAP;
    return slot;
  });
}

/** The page nearest to a height on the canvas. */
export function slotAt(slots: readonly Slot[], y: number): Slot {
  let [low, high] = [0, slots.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    const border = (slots[middle]!.y + slots[middle]!.height + slots[middle + 1]!.y) / 2;
    if (y < border) high = middle;
    else low = middle + 1;
  }
  return slots[low]!;
}

/** Hides the tiny errors of adding and subtracting, so saving again and again never moves a shape. */
const clean = (value: number) => Math.round(value * 1e6) / 1e6 + 0; // + 0 turns -0 into 0

/** Copies shapes between a page, where 0, 0 is its corner, and the canvas. */
export function shift<T extends ExcalidrawElement>(elements: readonly T[], slot: Slot, to: "strip" | "page"): T[] {
  return elements.map((element) =>
    to === "strip" ? { ...element, x: element.x + slot.x, y: element.y + slot.y } : { ...element, x: clean(element.x - slot.x), y: clean(element.y - slot.y) },
  );
}

/** The middle of strokes and arrows, seen from their first point. Excalidraw makes a new list for every change. */
const middles = new WeakMap<object, number>();

function middleOf(element: ExcalidrawElement): number {
  if (!("points" in element)) return element.y + element.height / 2;
  let middle = middles.get(element.points);
  if (middle === undefined) {
    let [top, bottom] = [Infinity, -Infinity];
    for (const [, y] of element.points) {
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    middle = element.points.length ? (top + bottom) / 2 : 0;
    middles.set(element.points, middle);
  }
  return element.y + middle;
}

/** The page each shape belongs to, by shape id: the one its middle is on or nearest to. */
export function pagesOf(elements: readonly ExcalidrawElement[], slots: readonly Slot[]): Map<string, string> {
  const alive = new Map(elements.flatMap((element) => (element.isDeleted ? [] : [[element.id, element]])));
  /** A label goes with its box, and everything in a frame with the frame. */
  const leader = (element: ExcalidrawElement): ExcalidrawElement => {
    for (let steps = 0; steps < 5; steps++) {
      const next = (element.type === "text" && element.containerId && alive.get(element.containerId)) || (element.frameId && alive.get(element.frameId));
      if (!next) break;
      element = next;
    }
    return element;
  };
  return new Map(elements.map((element) => [element.id, slotAt(slots, middleOf(leader(element))).id]));
}
