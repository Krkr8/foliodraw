import { expect, it } from "vitest";
import { MM, paperLines } from "../../src/shared/paperLines";

const A4 = { width: 794, height: 1123 };
const LETTER = { width: 816, height: 1056 };
const gaps = (values: number[]) => values.slice(1).map((value, i) => value - values[i]!);

it("draws a grid of 5 mm with the margin 25 mm from its side", () => {
  const left = paperLines(A4, "grid", "left");
  expect(gaps(left.across).every((gap) => Math.abs(gap - 5 * MM) < 1e-6)).toBe(true);
  expect(gaps(left.down).every((gap) => Math.abs(gap - 5 * MM) < 1e-6)).toBe(true);
  expect(left.margin).toBeCloseTo(25 * MM, 0);
  expect(left.down).toContain(left.margin);
  expect(paperLines(A4, "grid", "right").margin).toBeCloseTo(794 - 25 * MM, 0);
});

it("never moves the grid when the side changes", () => {
  for (const size of [A4, LETTER])
    for (const style of ["grid", "dots", "lines"] as const) {
      const [left, right] = [paperLines(size, style, "left"), paperLines(size, style, "right")];
      expect({ ...right, margin: 0 }).toEqual({ ...left, margin: 0 });
      expect(left.margin! + right.margin!).toBeCloseTo(size.width, 6);
    }
});

it("has lines of 8 mm across the page, and nothing on blank paper", () => {
  const lines = paperLines(A4, "lines", "left");
  expect(gaps(lines.across).every((gap) => Math.abs(gap - 8 * MM) < 1e-6)).toBe(true);
  expect(lines.down).toEqual([]);
  expect(lines.across[0]).toBeGreaterThan(60); // room for a title
  expect(paperLines(A4, "blank", "left")).toEqual({ across: [], down: [], margin: null });
});

it("stays inside the page", () => {
  const { across, down } = paperLines(LETTER, "grid", "left");
  for (const y of across) expect(y > 0 && y < 1056).toBe(true);
  for (const x of down) expect(x > 0 && x < 816).toBe(true);
});
