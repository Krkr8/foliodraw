import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { covers, isSlim, readMarks, shapesOf, slim, withMarks, writeMarks, type ShapeMarks } from "./marks";
import type { PageFile } from "./types";

/**
 * Takes the weight off shapes that were deleted before a time: what stays says
 * that they were, for devices that don't know it yet. If one of those had
 * changed such a shape, it still has all of it.
 */
export function withoutOldShapes(page: PageFile, before: number): PageFile {
  const marks = new Map<string, ShapeMarks>(Object.entries(page.marks?.shapes ?? {}));
  let isChanged = false;
  const elements = shapesOf(page).map((shape) => {
    if (!shape.isDeleted || isSlim(shape) || !(shape.updated < before)) return shape;
    const state = readMarks(shape, marks.get(shape.id));
    // A piece that's hidden because the stroke was cut in another way isn't deleted.
    if (!state.seen || !covers(state.seen, state.counts)) return shape;
    isChanged = true;
    const small = slim(shape, state);
    const mark = writeMarks(state, small);
    if (mark) marks.set(shape.id, mark);
    else marks.delete(shape.id);
    return small;
  });
  return isChanged ? withMarks({ ...page, elements: elements as unknown as ExcalidrawElement[] }, marks, page.marks?.background) : page;
}
