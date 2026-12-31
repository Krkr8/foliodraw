import type { ExcalidrawElement, ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";

export const NOTE_COLORS = { Yellow: "#ffec99", Green: "#b2f2bb", Blue: "#a5d8ff", Pink: "#fcc2d7", Gray: "#e9ecef" };
export type NoteColor = keyof typeof NOTE_COLORS;

const COLORS: string[] = Object.values(NOTE_COLORS);

/** Notes from before 0.3.1 have no mark, but nothing else looks like them. */
const isNote = ({ type, isDeleted, customData, strokeColor, fillStyle, backgroundColor }: ExcalidrawElement) =>
  type === "rectangle" && !isDeleted && (customData?.note === true || (strokeColor === "transparent" && fillStyle === "solid" && COLORS.includes(backgroundColor)));

function middleOf({ x, y, points }: ExcalidrawFreeDrawElement): { x: number; y: number } {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [px, py] of points) {
    [left, right] = [Math.min(left, px), Math.max(right, px)];
    [top, bottom] = [Math.min(top, py), Math.max(bottom, py)];
  }
  return { x: x + (left + right) / 2, y: y + (top + bottom) / 2 };
}

function isOn(note: ExcalidrawElement, { x, y }: { x: number; y: number }): boolean {
  // Seen from the note, if it's turned.
  const [dx, dy] = [x - note.x - note.width / 2, y - note.y - note.height / 2];
  const [cos, sin] = [Math.cos(-note.angle), Math.sin(-note.angle)];
  return Math.abs(dx * cos - dy * sin) <= note.width / 2 && Math.abs(dx * sin + dy * cos) <= note.height / 2;
}

/** The note each pen stroke is written on: the uppermost one below it. */
function notesOfInk(elements: readonly ExcalidrawElement[]): Map<string, string> {
  const owners = new Map<string, string>();
  const notes: ExcalidrawElement[] = [];
  for (const element of elements) {
    if (isNote(element)) notes.push(element);
    else if (notes.length && element.type === "freedraw" && !element.isDeleted && !element.locked && element.points.length) {
      const middle = middleOf(element);
      const note = notes.findLast((note) => isOn(note, middle));
      // A circle around the note has its middle there, too.
      if (note && element.points.filter(([x, y]) => isOn(note, { x: element.x + x, y: element.y + y })).length * 2 >= element.points.length) owners.set(element.id, note.id);
    }
  }
  return owners;
}

export const inkOn = (notes: ReadonlySet<string>, elements: readonly ExcalidrawElement[]): string[] => [...notesOfInk(elements)].flatMap(([ink, note]) => (notes.has(note) ? [ink] : []));
export const noteUnder = (inkId: string, elements: readonly ExcalidrawElement[]): string | undefined => notesOfInk(elements).get(inkId);
