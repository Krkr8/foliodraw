import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { updateMarks } from "../../src/shared/marks";
import type { PageFile } from "../../src/shared/types";

/*
 * A small stand-in for a device: a page, and changes to it the way Excalidraw
 * makes them, with a higher version and a new nonce.
 */

type Shape = Record<string, unknown> & { id: string; version: number; versionNonce: number; isDeleted: boolean };

let nonce = 1;
const shapesOf = (page: PageFile) => page.elements as unknown as Shape[];

export const shape = (id: string, more: object = {}): Shape => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  angle: 0,
  strokeColor: "black",
  backgroundColor: "transparent",
  groupIds: [],
  frameId: null,
  boundElements: null,
  index: `a${id}`,
  version: 5,
  versionNonce: nonce++ * 7919,
  isDeleted: false,
  updated: 1,
  ...more,
});
export const label = (id: string, containerId: string, text: string, more: object = {}) => shape(id, { type: "text", text, originalText: text, fontSize: 20, containerId, ...more });

export const page = (...elements: Shape[]): PageFile => ({
  type: "excalidraw",
  version: 2,
  source: "foliodraw",
  folio: { format: 1, id: "p", docId: "d", position: { v: "a0", n: 1, d: "x" }, deleted: { v: false, n: 1, d: "x" } },
  elements: elements as unknown as ExcalidrawElement[],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
});

/** One change by one device. Each entry changes a shape, or adds it. */
export function edit(before: PageFile, device: number, changes: Record<string, object>, background = before.appState.viewBackgroundColor): PageFile {
  const left = new Map(Object.entries(changes));
  const elements = shapesOf(before).map((element) => {
    const change = left.get(element.id);
    left.delete(element.id);
    return change ? { ...element, ...change, version: element.version + 1, versionNonce: nonce++ * 7919 } : element;
  });
  const added = [...left].map(([id, more]) => shape(id, more));
  return updateMarks(before, { ...before, elements: [...elements, ...added] as unknown as ExcalidrawElement[], appState: { viewBackgroundColor: background } }, device);
}

export const get = (page: PageFile, id: string) => shapesOf(page).find((element) => element.id === id)!;
export const visible = (page: PageFile) => shapesOf(page).filter(({ isDeleted }) => !isDeleted).map(({ id }) => id).sort();

/** Always the same numbers for the same seed (mulberry32). */
export function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, below: (n: number) => Math.floor(next() * n), of: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
}
