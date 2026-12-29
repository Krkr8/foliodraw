import type { Slot } from "../../shared/strip";
import type { WantedPage } from "../pdf/pageImages";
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

/** Pages beyond the view that get drawn ahead, in each direction. */
const AHEAD = 2;

/** The pages in view and what the window shows of each, the ones nearest to its middle first, then the pages around them. */
export function wantedPages(slots: readonly Slot[], look: Look): WantedPage[] {
  const { top, bottom } = viewOf(look);
  const [left, right] = [-look.scrollX, look.width / look.zoom - look.scrollX];
  const middle = (top + bottom) / 2;
  const first = slots.findIndex(({ y, height }) => y + height > top);
  if (first < 0) return [];
  const end = slots.findIndex(({ y }, i) => i >= first && y >= bottom);
  const last = end < 0 ? slots.length : end;
  const page = ({ id, width, height }: Slot, part: WantedPage["part"]) => ({ id, width, height, part });
  const inView = slots
    .slice(first, last)
    .toSorted((a, b) => Math.abs(a.y + a.height / 2 - middle) - Math.abs(b.y + b.height / 2 - middle))
    .map((slot) => {
      const x = Math.max(0, left - slot.x);
      const y = Math.max(0, top - slot.y);
      return page(slot, { x, y, width: Math.max(0, Math.min(slot.width, right - slot.x) - x), height: Math.min(slot.height, bottom - slot.y) - y });
    });
  const around = Array.from({ length: AHEAD }, (_, i) => [slots[last + i], slots[first - 1 - i]]).flat();
  return [...inView, ...around.flatMap((slot) => (slot ? [page(slot, null)] : []))];
}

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
