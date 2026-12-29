/** About a hundredth of a millimeter on paper. */
const TOLERANCE = 0.05;

type Point = readonly [x: number, y: number];

/**
 * Excalidraw outlines a pen stroke with a curve for each of its points and
 * dozens for its round ends, however thin it is. This says the same with
 * straight lines, as many as it takes that nobody sees a difference. It's in
 * hundredths, because a PDF needs up to three times the space for fractions.
 * Null if it's another kind of path.
 */
export function lighterStroke(d: string): string | null {
  const parts = /^M ([^A-Za-z]+) Q ([^A-Za-z]+) L [^A-Za-z]+ Z$/.exec(d);
  if (!parts) return null;
  const values = `${parts[1]} ${parts[2]}`.trim().split(/[\s,]+/).map(Number);
  if (values.length % 4 !== 2 || !values.every(Number.isFinite)) return null;

  let from: Point = [values[0]!, values[1]!];
  const points = [from];
  for (let i = 2; i < values.length; i += 4) {
    const [cx, cy, x, y] = values.slice(i, i + 4) as [number, number, number, number];
    const bend = Math.hypot(from[0] - 2 * cx + x, from[1] - 2 * cy + y);
    const steps = Math.max(1, Math.ceil(Math.sqrt(bend / (4 * TOLERANCE) / 0.3)));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
      points.push([a * from[0] + b * cx + c * x, a * from[1] + b * cy + c * y]);
    }
    from = [x, y];
  }
  return `M${simplify(points).map(([x, y]) => `${Math.round(x * 100)},${Math.round(y * 100)}`).join("L")}Z`;
}

/** Leaves out points that are almost on the line between others (Ramer, Douglas and Peucker). */
function simplify(points: readonly Point[]): Point[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const open: [number, number][] = [[0, points.length - 1]];
  for (let range = open.pop(); range; range = open.pop()) {
    const [first, last] = range;
    const [ax, ay] = points[first]!;
    const [dx, dy] = [points[last]![0] - ax, points[last]![1] - ay];
    const length = dx * dx + dy * dy;
    let [worst, at] = [TOLERANCE, 0];
    for (let i = first + 1; i < last; i++) {
      const [x, y] = [points[i]![0] - ax, points[i]![1] - ay];
      const t = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / length)) : 0;
      const distance = Math.hypot(x - t * dx, y - t * dy);
      if (distance > worst) [worst, at] = [distance, i];
    }
    if (!at) continue;
    keep[at] = 1;
    open.push([first, at], [at, last]);
  }
  return points.filter((_, i) => keep[i]);
}
