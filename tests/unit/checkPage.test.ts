import { expect, it } from "vitest";
import { parsePage } from "../../src/shared/checkPage";
import { edit, page, shape } from "./merging";

const read = (changes: object) => parsePage(JSON.stringify({ ...page(shape("1")), ...changes }));

it("reads notes about changes back as they were written", () => {
  const start = page(shape("1"), shape("2"));
  const changed = edit(edit(start, 5, { 1: { x: 3 }, 2: { isDeleted: true } }, "#eeeeee"), 6, { 1: { strokeColor: "red" } });
  expect(parsePage(JSON.stringify(changed)).marks).toEqual(changed.marks);
  expect(changed.marks?.shapes).toHaveProperty("1");
});

it("leaves out notes that make no sense, and keeps the page", () => {
  for (const marks of [5, [], { shapes: [] }, { shapes: { 1: 3 } }, { shapes: { 1: { b: [1] } } }, { shapes: { 1: { b: ["1", 2] } } }, { shapes: { 1: { b: [1, 2], c: { x: 1 } } } }, { shapes: { 1: { b: [1, 2], x: { a: 1 } } } }, { shapes: { 1: { b: [1, 2], g: 2 } } }, { background: [1] }]) {
    expect(read({ marks }).marks, JSON.stringify(marks)).toBeUndefined();
    expect(read({ marks }).elements).toHaveLength(1);
  }
});

it("refuses counts of changes that aren't numbers", () => {
  expect(() => read({ folio: { ...page().folio, edits: { 5: "many" } } })).toThrow();
  expect(() => read({ folio: { ...page().folio, seen: { __proto__x: 1 } } })).toThrow();
});
