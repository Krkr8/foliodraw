import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { expect, it } from "vitest";
import { inkOn, noteUnder } from "../../src/renderer/editor/notes";

const element = (id: string, more: object) => ({ id, isDeleted: false, locked: false, angle: 0, ...more }) as unknown as ExcalidrawElement;
const note = (id: string, x: number, y: number, more: object = {}) =>
  element(id, { type: "rectangle", x, y, width: 200, height: 100, strokeColor: "transparent", fillStyle: "solid", backgroundColor: "#ffec99", ...more });
/** A stroke that begins at its right end, so x isn't its left side. */
const stroke = (id: string, right: number, y: number, more: object = {}) => element(id, { type: "freedraw", x: right, y, width: 40, height: 10, points: [[0, 0], [-40, 10]], ...more });
const on = (notes: string[], ...elements: ExcalidrawElement[]) => inkOn(new Set(notes), elements);

it("finds the strokes whose middle is on the note", () => {
  expect(on(["n"], note("n", 0, 0), stroke("inside", 100, 50), stroke("over the edge", 215, 50), stroke("mostly outside", 235, 50), stroke("below", 100, 120))).toEqual(["inside", "over the edge"]);
});

it("takes only pen strokes that are above the note and still there", () => {
  const box = element("box", { type: "rectangle", x: 10, y: 10, width: 20, height: 20, strokeColor: "#000000", backgroundColor: "transparent", fillStyle: "solid" });
  expect(on(["n"], stroke("under it", 100, 50), note("n", 0, 0), box, stroke("deleted", 100, 50, { isDeleted: true }), stroke("locked", 100, 50, { locked: true }))).toEqual([]);
});

it("gives a stroke to the uppermost note below it", () => {
  const elements = [note("a", 0, 0), stroke("on a", 100, 50), note("b", 50, 20), stroke("on b", 100, 50), stroke("beside b", 45, 10)];
  expect(on(["a"], ...elements)).toEqual(["on a", "beside b"]);
  expect(on(["b"], ...elements)).toEqual(["on b"]);
  expect(on(["a", "b"], ...elements)).toEqual(["on a", "on b", "beside b"]);
  expect(noteUnder("on b", elements)).toBe("b");
  expect(noteUnder("a", elements)).toBeUndefined();
});

it("leaves a circle around the note alone, but not one drawn on it", () => {
  const circle = (id: string, radius: number) =>
    element(id, { type: "freedraw", x: 100 + radius, y: 50, width: 2 * radius, height: 2 * radius, points: Array.from({ length: 41 }, (_, i) => [radius * (Math.cos((i * Math.PI) / 20) - 1), radius * Math.sin((i * Math.PI) / 20)]) });
  expect(on(["n"], note("n", 0, 0), circle("around", 300), circle("on it", 40))).toEqual(["on it"]);
});

it("follows a turned note", () => {
  const turned = note("n", 0, 0, { angle: Math.PI / 2 }); // now from 50, -50 to 150, 150
  expect(on(["n"], turned, stroke("in what it covers now", 120, 130), stroke("in what it covered", 40, 50))).toEqual(["in what it covers now"]);
});

it("knows a note by its mark, whatever its color, and older ones by their look", () => {
  const marked = note("n", 0, 0, { backgroundColor: "#ffffff", strokeColor: "#000000", customData: { note: true } });
  expect(on(["n"], marked, stroke("s", 100, 50))).toEqual(["s"]);
  expect(on(["n"], note("n", 0, 0, { backgroundColor: "#ffffff" }), stroke("s", 100, 50))).toEqual([]);
});
