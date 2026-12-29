import { generateNKeysBetween } from "fractional-indexing";
import type { PageHead } from "../../shared/types";

/** By position, then by id, so every device shows the same order. */
export function byPosition(a: PageHead, b: PageHead): number {
  const [p, q] = [a.position.v, b.position.v];
  if (p !== q) return p < q ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

/**
 * A position right after the page `after`, or before all pages. Two devices can
 * give pages the same position, and nothing fits between those: the ones that
 * follow with an equal position move along.
 */
export function positionAfter(pages: readonly PageHead[], after: string | null): { position: string; moved: { id: string; position: string }[] } {
  const at = after === null ? 0 : pages.findIndex((page) => page.id === after) + 1;
  if (after !== null && at === 0) throw new Error("That page isn't there any more");
  const lower = pages[at - 1]?.position.v ?? null;
  let end = at;
  while (lower !== null && pages[end]?.position.v === lower) end++;
  const [position, ...rest] = generateNKeysBetween(lower, pages[end]?.position.v ?? null, 1 + end - at);
  return { position: position!, moved: pages.slice(at, end).map(({ id }, i) => ({ id, position: rest[i]! })) };
}
