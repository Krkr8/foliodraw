import { withFullEnds } from "../editor/strokeEnds";
import type { ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";

export type Point = readonly [x: number, y: number];
type Range = [from: number, to: number];

const random = () => Math.floor(Math.random() * 2 ** 31);

/** The stroke's points on the canvas, with its rotation applied. */
function scenePoints({ points, x, y, angle }: ExcalidrawFreeDrawElement): Point[] {
  const plain = points.map(([px, py]): Point => [x + px, y + py]);
  if (!angle) return plain;
  const { left, top, right, bottom } = bounds(plain);
  const [cx, cy] = [(left + right) / 2, (top + bottom) / 2];
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return plain.map(([px, py]) => [cx + (px - cx) * cos - (py - cy) * sin, cy + (px - cx) * sin + (py - cy) * cos]);
}

function bounds(points: readonly Point[]) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
}

// Excalidraw changes shapes in place and counts `version` up.
const known = new WeakMap<ExcalidrawFreeDrawElement, { version: number; points: Point[]; box: ReturnType<typeof bounds> }>();

function measured(stroke: ExcalidrawFreeDrawElement) {
  let entry = known.get(stroke);
  if (entry?.version !== stroke.version) {
    const points = scenePoints(stroke);
    entry = { version: stroke.version, points, box: bounds(points) };
    known.set(stroke, entry);
  }
  return entry!;
}

/** Which part of the line from `p` to `q` (0 to 1) is less than `radius` from the line from `a` to `b`. */
function covered(p: Point, q: Point, a: Point, b: Point, radius: number): Range | null {
  const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
  // The eraser's outline is convex, so the parts inside its pieces (two circles
  // and the rectangle between them) always join up to one.
  let from = Infinity;
  let to = -Infinity;
  const add = (start: number, end: number) => {
    start = Math.max(0, start);
    end = Math.min(1, end);
    if (start > end) return;
    from = Math.min(from, start);
    to = Math.max(to, end);
  };

  for (const [cx, cy] of [a, b]) {
    const [fx, fy] = [p[0] - cx, p[1] - cy];
    const A = dx * dx + dy * dy;
    const B = fx * dx + fy * dy;
    const C = fx * fx + fy * fy - radius * radius;
    if (A === 0) {
      if (C < 0) add(0, 1);
      continue;
    }
    const root = B * B - A * C;
    if (root > 0) add((-B - Math.sqrt(root)) / A, (-B + Math.sqrt(root)) / A);
  }

  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length > 0) {
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let start = 0;
    let end = 1;
    const clip = (value: number, change: number, low: number, high: number) => {
      if (change === 0) {
        if (value <= low || value >= high) end = -1;
        return;
      }
      const [t0, t1] = [(low - value) / change, (high - value) / change];
      start = Math.max(start, Math.min(t0, t1));
      end = Math.min(end, Math.max(t0, t1));
    };
    const [fx, fy] = [p[0] - a[0], p[1] - a[1]];
    clip(fx * ux + fy * uy, dx * ux + dy * uy, 0, length);
    clip(fy * ux - fx * uy, dy * ux - dx * uy, -radius, radius);
    if (start < end) add(start, end);
  }
  return from < to ? [from, to] : null;
}

const between = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * What an eraser of this radius leaves of a stroke after moving along `path`
 * (in canvas units): null if it didn't touch it, no pieces if nothing is left.
 */
export function splitStroke(stroke: ExcalidrawFreeDrawElement, path: readonly Point[], radius: number): ExcalidrawFreeDrawElement[] | null {
  const { points, box } = measured(stroke);
  const swept = bounds(path);
  if (box.left > swept.right + radius || box.right < swept.left - radius || box.top > swept.bottom + radius || box.bottom < swept.top - radius) return null;

  const isDot = Math.hypot(box.right - box.left, box.bottom - box.top) < 0.01;
  const line = isDot ? [points[0]!, points[0]!] : points;

  // Positions along the stroke: 2.5 is halfway between its points 2 and 3.
  const erased: Range[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [p, q] = [line[i]!, line[i + 1]!];
    for (let k = 0; k < Math.max(1, path.length - 1); k++) {
      const a = path[k]!;
      const b = path[k + 1] ?? a;
      if (Math.min(p[0], q[0]) > Math.max(a[0], b[0]) + radius || Math.max(p[0], q[0]) < Math.min(a[0], b[0]) - radius) continue;
      const part = covered(p, q, a, b, radius);
      if (part) erased.push([i + part[0], i + part[1]]);
    }
  }
  if (!erased.length) return null;
  if (isDot) return [];

  erased.sort(([a], [b]) => a - b);
  const kept: Range[] = [];
  let position = 0;
  for (const [from, to] of erased) {
    if (from > position) kept.push([position, from]);
    position = Math.max(position, to);
  }
  if (position < line.length - 1) kept.push([position, line.length - 1]);

  const pressures = stroke.pressures.length ? stroke.pressures : null;
  const pressureAt = (i: number) => pressures![Math.min(i, pressures!.length - 1)]!;
  const at = (position: number): Point => {
    const i = Math.min(Math.floor(position), line.length - 2);
    return [between(line[i]![0], line[i + 1]![0], position - i), between(line[i]![1], line[i + 1]![1], position - i)];
  };

  return kept.flatMap(([from, to]) => {
    const positions = [from];
    for (let i = Math.floor(from) + 1; i < to; i++) positions.push(i);
    positions.push(to);
    const piece = positions.map(at);
    let length = 0;
    for (let i = 1; i < piece.length; i++) length += Math.hypot(piece[i]![0] - piece[i - 1]![0], piece[i]![1] - piece[i - 1]![1]);
    if (length < radius / 10) return []; // a crumb
    const [x, y] = piece[0]!;
    const { left, top, right, bottom } = bounds(piece);
    const local = piece.map(([px, py]) => [px - x, py - y]) as unknown as ExcalidrawFreeDrawElement["points"];
    return withFullEnds([
      {
        ...stroke,
        id: crypto.randomUUID(),
        index: null,
        seed: random(),
        version: 1,
        versionNonce: random(),
        updated: Date.now(),
        boundElements: null,
        customData: { ...stroke.customData, splitFrom: stroke.customData?.splitFrom ?? stroke.id },
        x,
        y,
        width: right - left,
        height: bottom - top,
        angle: 0 as ExcalidrawFreeDrawElement["angle"],
        points: local,
        pressures: pressures ? positions.map((p) => between(pressureAt(Math.floor(p)), pressureAt(Math.ceil(p)), p % 1)) : [],
        lastCommittedPoint: stroke.lastCommittedPoint && local.at(-1)!,
      },
    ]);
  });
}
