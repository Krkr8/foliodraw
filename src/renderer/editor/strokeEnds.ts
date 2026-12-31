import type { ExcalidrawElement, ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";

/** Each time, the outline comes 57% closer to the last point. After this many it's there, to within a hundredth. */
const TIMES = 6;

/**
 * Excalidraw smooths a stroke by letting its outline follow the points with a
 * delay. Right after drawing it adds the missing end. After reading a file or
 * in an export it doesn't, and quick strokes end too early. With the last
 * point repeated, the outline arrives there by itself.
 */
export function withFullEnds<T extends ExcalidrawElement>(elements: readonly T[]): T[] {
  return elements.map((element) => (element.type === "freedraw" ? (fullEnd(element) as unknown as T) : element));
}

function fullEnd(stroke: ExcalidrawFreeDrawElement): ExcalidrawFreeDrawElement {
  const { points, pressures } = stroke;
  const last = points.at(-1);
  if (!last) return stroke;
  let there = 1;
  while (there < points.length && points.at(-1 - there)![0] === last[0] && points.at(-1 - there)![1] === last[1]) there++;
  const isDot = points.every(([x, y]) => Math.abs(x - last[0]) < 0.01 && Math.abs(y - last[1]) < 0.01);
  const missing = TIMES - there;
  if (missing <= 0 || isDot) return stroke;
  const more = <V>(value: V) => Array<V>(missing).fill(value);
  return {
    ...stroke,
    points: [...points, ...more(last)],
    pressures: pressures.length === points.length ? [...pressures, ...more(pressures.at(-1)!)] : pressures,
  };
}
