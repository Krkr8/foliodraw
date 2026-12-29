import type { Slot } from "../../shared/strip";
import type { View } from "./pageStore";

/** What the window shows of the canvas. The sizes are in pixels, the scroll positions in canvas units, as in Excalidraw. */
export interface Look {
  scrollX: number;
  scrollY: number;
  zoom: number;
  width: number;
  height: number;
}

/** Where someone was in a notebook: how far below a page's top the window began. */
export interface Place {
  pageId: string;
  y: number;
  zoom: number;
}

/** Excalidraw's toolbar is above the first page, its other buttons below the last. */
const ABOVE = 84;
const BELOW = 96;
const BESIDE = 16;

const widest = (slots: readonly Slot[]) => Math.max(...slots.map(({ width }) => width));

export const viewOf = ({ scrollY, zoom, height }: Look): View => ({ top: -scrollY, bottom: height / zoom - scrollY });

export function placeOf(slots: readonly Slot[], pageId: string, { scrollY, zoom }: Look): Place {
  return { pageId, y: -scrollY - slots.find(({ id }) => id === pageId)!.y, zoom };
}

export function startAt(slots: readonly Slot[], place: Place | null, { width }: Pick<Look, "width">): Pick<Look, "scrollX" | "scrollY" | "zoom"> {
  const page = place && slots.find(({ id }) => id === place.pageId);
  const zoom = page ? place.zoom : Math.min(1, (width - 2 * BESIDE) / widest(slots));
  return { zoom, scrollX: width / 2 / zoom, scrollY: page ? -(page.y + place.y) : ABOVE / zoom };
}

/** Where to scroll to show a page: its top below the toolbar, or all of it in the middle if it fits. */
export function scrollTo({ y, height: page }: Slot, { zoom, height }: Pick<Look, "zoom" | "height">): number {
  const top = ABOVE / zoom;
  const middle = (height / zoom - page) / 2;
  return Math.max(top, middle) - y;
}

const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

/** Endless space around the pages would only be a place to get lost in. */
export function keepInReach(slots: readonly Slot[], { scrollX, scrollY, zoom, width, height }: Look): { scrollX: number; scrollY: number } {
  const half = widest(slots) / 2;
  const right = width / zoom - half;
  const last = slots.at(-1)!;
  const end = Math.min((height - BELOW) / zoom - last.height, scrollTo(last, { zoom, height }) + last.y) - last.y;
  const top = scrollTo(slots[0]!, { zoom, height });
  return {
    scrollX: between(Math.min(half, right - BESIDE / zoom), scrollX, Math.max(right, half + BESIDE / zoom)),
    scrollY: between(Math.min(end, top), scrollY, top),
  };
}
