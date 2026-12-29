import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { PageHead } from "./types";

/** By position, then by id, so every device shows the same order. */
export function byPosition(a: PageHead, b: PageHead): number {
  const [p, q] = [a.position.v, b.position.v];
  if (p !== q) return p < q ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

/** How often the space for several pages is halved. Two devices end up in the same part once in 65,536 times. */
const HALVINGS = 16;

/**
 * A position right after the page `after`, or before all pages. Two devices can
 * give pages the same position, and nothing fits between those: the ones that
 * follow with an equal position move along.
 */
export function positionAfter(pages: readonly PageHead[], after: string | null): { position: string; moved: { id: string; position: string }[] } {
  const { positions, moved } = positionsAfter(pages, after, 1);
  return { position: positions[0]!, moved };
}

/**
 * The same for several pages in a row. They go into a small part of the space,
 * chosen by chance: if two devices insert pages at the same place, they
 * wouldn't stay together otherwise.
 */
export function positionsAfter(pages: readonly PageHead[], after: string | null, count: number): { positions: string[]; moved: { id: string; position: string }[] } {
  const at = after === null ? 0 : pages.findIndex((page) => page.id === after) + 1;
  if (after !== null && at === 0) throw new Error("That page isn't there any more");
  const lower = pages[at - 1]?.position.v ?? null;
  let end = at;
  while (lower !== null && pages[end]?.position.v === lower) end++;
  const [first, ...rest] = generateNKeysBetween(lower, pages[end]?.position.v ?? null, 1 + end - at);
  const moved = pages.slice(at, end).map(({ id }, i) => ({ id, position: rest[i]! }));
  if (count === 1) return { positions: [first!], moved };

  let [from, to] = [lower ?? first!, lower === null ? (rest[0] ?? pages[end]?.position.v ?? null) : first!];
  to ??= generateKeyBetween(from, null);
  for (let i = 0; i < HALVINGS; i++) {
    const middle = generateKeyBetween(from, to);
    if (Math.random() < 0.5) from = middle;
    else to = middle;
  }
  return { positions: generateNKeysBetween(from, to, count), moved };
}
