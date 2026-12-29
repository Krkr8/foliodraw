import type { PageSize, PaperStyle, Side } from "./types";

/** One millimeter: 96 units are one inch. */
export const MM = 96 / 25.4;
const CELL = 5 * MM;
const LINE = 8 * MM;
const MARGIN = 25 * MM;
/** Lined paper leaves room for a title. */
const FIRST_LINE = 3 * LINE;

export interface PaperLines {
  /** Heights of the lines that go across the page. */
  across: number[];
  /** Positions of the lines that go down the page. */
  down: number[];
  margin: number | null;
}

const steps = (from: number, to: number, step: number) => {
  const count = Math.floor((to - from) / step - 1e-9) + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => from + i * step);
};

/** Where the lines of a page are, counted from its corner. Dots are where a grid's lines would cross. */
export function paperLines({ width, height }: PageSize, style: PaperStyle, side: Side): PaperLines {
  if (style === "blank") return { across: [], down: [], margin: null };
  if (style === "lines") return { across: steps(FIRST_LINE, height, LINE), down: [], margin: side === "left" ? MARGIN : width - MARGIN };
  // From the middle, so it looks the same from both sides and doesn't move when the margin does.
  const first = (width / 2) % CELL;
  const down = steps(first > 1 ? first : first + CELL, width - 1, CELL);
  const margin = down.reduce((best, x) => (Math.abs(x - MARGIN) < Math.abs(best - MARGIN) ? x : best));
  return { across: steps(CELL, height, CELL), down, margin: side === "left" ? margin : width - margin };
}
