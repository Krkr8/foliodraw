import { paperLines, type PaperLines } from "../../shared/paperLines";
import type { Slot } from "../../shared/strip";
import type { PaperStyle, Side } from "../../shared/types";
import type { Picture } from "../pdf/pageImages";
import type { Look } from "./look";

/** Always the light colors: in the dark theme, CSS darkens this canvas the way Excalidraw darkens its own. */
export const PAPER_COLORS = { desk: "#ebebf0", page: "#ffffff", edge: "#d4d4de", line: "#cdd7ea", dot: "#a9b6d0", margin: "#e8837b", note: "#6b6b7b" };

export interface PaperLook {
  paperOf(pageId: string): PaperStyle;
  side: Side;
  /** What there is so far of a PDF's page; null for pages with paper. */
  picturesOf(pageId: string): readonly Picture[] | null;
  /** A picture of what's written on it, while its real strokes aren't on the canvas. */
  inkOf(pageId: string): readonly Picture[];
  /** Something to say in place of what's on the page. */
  noteOn(pageId: string): string | null;
}

const known = new Map<string, PaperLines>();
function linesOf({ width, height }: Slot, style: PaperStyle, side: Side): PaperLines {
  const key = `${width} ${height} ${style} ${side}`;
  if (!known.has(key)) known.set(key, paperLines({ width, height }, style, side));
  return known.get(key)!;
}

/** Draws the pages that are in view. `scale` is how many real pixels one pixel of the window has. */
export function drawPaper(context: CanvasRenderingContext2D, slots: readonly Slot[], view: Look, scale: number, look: PaperLook) {
  const { width, height } = context.canvas;
  const unit = view.zoom * scale;
  // Whole pixels, or lines would differ in thickness and flicker while scrolling.
  const toX = (x: number) => Math.round((x + view.scrollX) * unit);
  const toY = (y: number) => Math.round((y + view.scrollY) * unit);
  const thin = Math.max(1, Math.round(0.8 * unit));
  const center = thin >> 1;

  context.fillStyle = PAPER_COLORS.desk;
  context.fillRect(0, 0, width, height);
  for (const slot of slots) {
    const [left, top, right, bottom] = [toX(slot.x), toY(slot.y), toX(slot.x + slot.width), toY(slot.y + slot.height)];
    if (bottom < 0) continue;
    if (top > height) break;
    const edge = Math.max(1, Math.round(scale));
    context.fillStyle = PAPER_COLORS.edge;
    context.fillRect(left - edge, top - edge, right - left + 2 * edge, bottom - top + 2 * edge);
    context.fillStyle = PAPER_COLORS.page;
    context.fillRect(left, top, right - left, bottom - top);

    const note = look.noteOn(slot.id);
    if (note) {
      context.fillStyle = PAPER_COLORS.note;
      context.font = `${14 * scale}px Assistant, system-ui, sans-serif`;
      context.textAlign = "center";
      context.fillText(note, (left + right) / 2, Math.min(bottom - 12 * scale, Math.max(top, 0) + 120 * scale), right - left - 16 * scale);
      continue;
    }
    const show = (pictures: readonly Picture[]) => {
      for (const { image, scale, x, y, width, height } of pictures) {
        // Pixel for pixel if it's as sharp as the screen; otherwise stretched until the sharp one is ready.
        const by = Math.abs(unit / scale - 1) < 1e-4 ? 1 : unit / scale;
        context.drawImage(image, left + x * by, top + y * by, width * by, height * by);
      }
    };
    const printed = look.picturesOf(slot.id);
    if (printed) show(printed);
    else drawLines(slot, left, top, right, bottom);
    show(look.inkOf(slot.id));
  }

  function drawLines(slot: Slot, left: number, top: number, right: number, bottom: number) {
    const style = look.paperOf(slot.id);
    const { across, down, margin } = linesOf(slot, style, look.side);
    // From far away, lines this close would only turn the page gray.
    const every = view.zoom < 0.25 ? 0 : view.zoom < 0.5 ? 2 : 1;
    const some = (values: number[], always: number) => (every ? values.filter((_, i) => (i - always) % every === 0) : []);
    const ys = some(across, every - 1).map((y) => toY(slot.y + y)).filter((y) => y > -10 && y < height + 10);
    const xs = some(down, margin === null ? 0 : down.indexOf(margin)).map((x) => toX(slot.x + x)).filter((x) => x > -10 && x < width + 10);
    if (style === "dots") {
      context.fillStyle = PAPER_COLORS.dot;
      const size = Math.max(1, Math.round(2 * unit));
      const half = size >> 1;
      context.beginPath();
      for (const y of ys) for (const x of xs) size < 4 ? context.rect(x - half, y - half, size, size) : (context.moveTo(x + size / 2, y), context.arc(x, y, size / 2, 0, 7));
      context.fill();
    } else {
      context.fillStyle = PAPER_COLORS.line;
      for (const y of ys) context.fillRect(left, y - center, right - left, thin);
      for (const x of xs) context.fillRect(x - center, top, thin, bottom - top);
    }
    if (margin !== null) {
      context.fillStyle = PAPER_COLORS.margin;
      const wide = Math.max(1, Math.round(1.8 * unit));
      context.fillRect(toX(slot.x + margin) - (wide >> 1), top, wide, bottom - top);
    }
  }
}
