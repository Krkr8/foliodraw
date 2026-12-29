import { describe, expect, it } from "vitest";
import { lighterStroke } from "../../src/shared/lighterStroke";

type Point = [number, number];
/** Writes an outline the way Excalidraw does. */
const outline = (points: Point[]) => {
  const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const short = ([x, y]: Point) => `${+x.toFixed(2)},${+y.toFixed(2)}`;
  const curve = points.flatMap((point, i) => [point, middle(point, points[(i + 1) % points.length]!)]);
  return `M ${short(points[0]!)} Q ${curve.map(short).join(" ")} L ${short(points[0]!)} Z`;
};
/** A thick wavy line with round ends made of many points. */
const wave = (thick: number, count = 60) => {
  const at = (i: number): Point => [i * 5, Math.sin(i / 4) * 30];
  const end = ([x, y]: Point, from: number) => Array.from({ length: 29 }, (_, k): Point => [x + Math.cos(from + (k * Math.PI) / 28) * thick, y + Math.sin(from + (k * Math.PI) / 28) * thick]);
  const side = (by: number) => Array.from({ length: count }, (_, i): Point => [at(i)[0], at(i)[1] + by]);
  return [...side(-thick), ...end(at(count - 1), -Math.PI / 2), ...side(thick).reverse(), ...end(at(0), Math.PI / 2)];
};
const numbers = (d: string) => (d.match(/-?[\d.]+/g) ?? []).map(Number);
const pairs = (values: number[]) => values.flatMap((x, i) => (i % 2 ? [] : [[x, values[i + 1]!] as Point]));
const inPixels = (d: string) => pairs(numbers(d).map((value) => value / 100));
/** Points on the curves Excalidraw describes. */
const sampled = (d: string) => {
  const [first, ...rest] = pairs(numbers(d));
  let from = first!;
  const points: Point[] = [from];
  for (let i = 0; i + 1 < rest.length; i += 2) {
    const [c, to] = [rest[i]!, rest[i + 1]!];
    for (let t = 0.1; t <= 1.001; t += 0.1) points.push([0, 1].map((k) => (1 - t) ** 2 * from[k]! + 2 * t * (1 - t) * c[k]! + t * t * to[k]!) as Point);
    from = to;
  }
  return points;
};
const distance = ([x, y]: Point, [ax, ay]: Point, [bx, by]: Point) => {
  const length = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length)) : 0;
  return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay));
};
const farthest = (points: Point[], line: Point[]) => Math.max(...points.map((point) => Math.min(...line.map((a, i) => distance(point, a, line[(i + 1) % line.length]!)))));

describe("lighterStroke", () => {
  for (const thick of [0.8, 4, 40]) {
    it(`looks the same with a line ${thick * 2} wide, and is much shorter`, () => {
      const before = outline(wave(thick));
      const after = lighterStroke(before)!;
      expect(after).toMatch(/^M[-\d, L]+Z$/); // whole numbers
      expect(farthest(sampled(before), inPixels(after))).toBeLessThan(0.07);
      // A PDF writes each of these curves with six numbers, and every one of them has up to nine digits.
      const curves = numbers(before).length / 4;
      expect(numbers(after).length).toBeLessThan(curves * 6 * 0.75);
    });
  }
  it("keeps a dot a dot", () => {
    const dot = outline(Array.from({ length: 13 }, (_, i): Point => [Math.cos((i / 13) * 2 * Math.PI), Math.sin((i / 13) * 2 * Math.PI)]));
    const after = inPixels(lighterStroke(dot)!);
    expect(farthest(sampled(dot), after)).toBeLessThan(0.07);
    expect(after.length).toBeGreaterThan(8);
  });
  it("leaves everything else alone", () => {
    for (const d of ["", "M0 0 L 10 10", "M0 0 C1 2, 3 4, 5 6", "M 1,2 Q 3,4 5,6 7,8 L 1,2 Z", "M 1,2 Q 3,4 NaN,6 L 1,2 Z"]) expect(lighterStroke(d)).toBeNull();
  });
});
