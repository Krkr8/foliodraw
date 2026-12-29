import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { generateNKeysBetween } from "fractional-indexing";

/**
 * Order keys for shapes that lie in this order: keys that fit stay, and the
 * rest (null, or out of order) get new ones in between.
 */
export function orderKeys(current: readonly (string | null | undefined)[]): string[] {
  try {
    const keys: string[] = [];
    let last: string | null = null;
    let waiting = 0;
    const fill = (upper: string | null) => {
      if (waiting) keys.push(...generateNKeysBetween(last, upper, waiting));
      waiting = 0;
    };
    for (const key of current) {
      if (!key || (last !== null && key <= last)) {
        waiting++;
        continue;
      }
      fill(key);
      keys.push(key);
      last = key;
    }
    fill(null);
    return keys;
  } catch {
    return generateNKeysBetween(null, null, current.length); // some key isn't a real one
  }
}

/**
 * Sorts a page's shapes by their order keys and makes sure those are right.
 * Excalidraw would do that when it reads them, but raise the version of every
 * shape it touches. A deletion from long ago could then win over a newer change.
 */
export function inOrder(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  /** Shapes without a key stay behind the one before them. */
  const groups: ExcalidrawElement[][] = [];
  for (const element of elements) {
    if (element.index || !groups.length) groups.push([element]);
    else groups.at(-1)!.push(element);
  }
  const keyOf = ([first]: ExcalidrawElement[]) => first!.index ?? "";
  groups.sort((a, b) => (keyOf(a) !== keyOf(b) ? (keyOf(a) < keyOf(b) ? -1 : 1) : a[0]!.id < b[0]!.id ? -1 : 1));
  const sorted = groups.flat();
  const keys = orderKeys(sorted.map(({ index }) => index));
  return sorted.map((element, i) => (element.index === keys[i] ? element : ({ ...element, index: keys[i] } as ExcalidrawElement)));
}
