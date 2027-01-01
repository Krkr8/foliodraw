import { describe, expect, it } from "vitest";
import { parsePage } from "../../src/shared/checkPage";
import { updateMarks } from "../../src/shared/marks";
import { mergePages } from "../../src/shared/mergePages";
import { withoutOldShapes } from "../../src/shared/oldShapes";
import { restoreVersion } from "../../src/shared/restoreVersion";
import type { PageFile } from "../../src/shared/types";
import { edit, get, label, page, shape, visible } from "./merging";

const [A, B, C] = [100, 200, 300];

/** Merges in both orders, which has to give the same page. */
function both(a: PageFile, b: PageFile, base?: PageFile) {
  const merged = mergePages(a, b, base);
  const other = mergePages(b, a, base);
  expect(other.page).toEqual(merged.page);
  expect(other.lost.map(({ id }) => id).sort()).toEqual(merged.lost.map(({ id }) => id).sort());
  expect(mergePages(merged.page, a).page).toEqual(merged.page);
  expect(mergePages(merged.page, merged.page).page).toBe(merged.page);
  return merged;
}

describe("the spec's rules", () => {
  const start = page(shape("1"), shape("2"));

  it("1: takes a change that only one side made", () => {
    const { page: merged, lost } = both(edit(start, A, { 1: { x: 50 } }), start, start);
    expect(get(merged, "1").x).toBe(50);
    expect(lost).toEqual([]);
  });

  it("2: keeps changes to different properties", () => {
    const { page: merged, lost } = both(edit(start, A, { 1: { strokeColor: "red" } }), edit(start, B, { 1: { x: 50, y: 20 } }), start);
    expect(get(merged, "1")).toMatchObject({ strokeColor: "red", x: 50, y: 20, version: 6 });
    expect(lost).toEqual([]);
  });

  it("2: never mixes a position from one side with a size from the other", () => {
    const { page: merged } = both(edit(start, A, { 1: { x: -40, width: 50 } }), edit(start, B, { 1: { x: 90 } }), start);
    expect([[-40, 50], [90, 10]]).toContainEqual([get(merged, "1").x, get(merged, "1").width]);
  });

  it("3: takes the higher version of the same property, and gives back the other", () => {
    const a = edit(edit(start, A, { 1: { strokeColor: "red" } }), A, { 1: { strokeColor: "pink" } });
    const { page: merged, lost } = both(a, edit(start, B, { 1: { strokeColor: "blue", x: 5 } }), start);
    expect(get(merged, "1")).toMatchObject({ strokeColor: "pink", x: 5 });
    expect(lost).toMatchObject([{ id: "1", strokeColor: "blue", x: 5 }]);
  });

  it("4: keeps a shape that was changed while the other side deleted it", () => {
    let a = edit(start, A, { 1: { x: 1 } });
    for (let x = 2; x < 6; x++) a = edit(a, A, { 1: { x } });
    a = edit(a, A, { 1: { isDeleted: true }, 2: { isDeleted: true } });
    const { page: merged } = both(a, edit(start, B, { 1: { strokeColor: "red" } }), start);
    expect(visible(merged)).toEqual(["1"]);
    expect(get(merged, "1")).toMatchObject({ strokeColor: "red", x: 5 });
  });

  it("4: brings a box back with the label that was edited, and a label with its box", () => {
    const start = page(shape("1", { boundElements: [{ id: "2", type: "text" }] }), label("2", "1", "Hello"));
    const gone = edit(start, A, { 1: { isDeleted: true }, 2: { isDeleted: true } });
    const text = both(gone, edit(start, B, { 2: { text: "Hello you" } }), start).page;
    expect(visible(text)).toEqual(["1", "2"]);
    expect(get(text, "2").text).toBe("Hello you");
    expect(get(text, "1").boundElements).toEqual([{ id: "2", type: "text" }]);
    expect(visible(both(gone, edit(start, B, { 1: { x: 9 } }), start).page)).toEqual(["1", "2"]);
  });

  it("5: shows one side's pieces of a stroke that both sides erased a part of", () => {
    const cut = (device: number, id: string, ...pieces: string[]) =>
      edit(start, device, { 1: { isDeleted: true, customData: { cutBy: id } }, ...Object.fromEntries(pieces.map((piece) => [piece, { customData: { cut: { id, of: "1", as: piece } } }])) });
    const { page: merged, lost } = both(cut(A, "ca", "a1", "a2"), cut(B, "cb", "b1"), start);
    expect([["2", "a1", "a2"], ["2", "b1"]]).toContainEqual(visible(merged));
    // The other side's choice: its pieces, without these.
    const other = lost.filter(({ isDeleted }) => !isDeleted).map(({ id }) => id).sort();
    expect([...other, ...visible(merged)].sort()).toEqual(["2", "a1", "a2", "b1"]);
    // Nothing comes back when everyone has seen it.
    expect(visible(mergePages(merged, edit(merged, C, { 2: { x: 3 } })).page)).toEqual(visible(merged));
  });

  it("6: keeps a page that was edited while the other side deleted it", () => {
    const deleted: PageFile = { ...start, folio: { ...start.folio, deleted: { v: true, n: 2, d: "a" }, seen: { ...start.folio.edits } } };
    expect(both(deleted, start).page.folio.deleted.v).toBe(true);
    const { page: merged } = both(deleted, edit(start, B, { 3: {} }));
    expect(merged.folio.deleted.v).toBe(false);
    expect(visible(merged)).toEqual(["1", "2", "3"]);
  });
});

describe("deleting", () => {
  const start = page(shape("1"));

  it("stays deleted when both sides deleted it, whatever they did before", () => {
    const a = edit(edit(start, A, { 1: { x: 5 } }), A, { 1: { isDeleted: true } });
    const b = edit(edit(start, B, { 1: { strokeColor: "red" } }), B, { 1: { isDeleted: true } });
    expect(visible(both(a, b).page)).toEqual([]);
  });

  it("stays deleted when the other side had only seen an older state", () => {
    const moved = edit(start, A, { 1: { x: 5 } });
    const deleted = edit(moved, B, { 1: { isDeleted: true } });
    expect(visible(both(deleted, start).page)).toEqual([]);
    expect(visible(both(deleted, moved).page)).toEqual([]);
  });

  it("comes back with undo", () => {
    const deleted = edit(start, A, { 1: { isDeleted: true } });
    expect(visible(both(edit(deleted, A, { 1: { isDeleted: false } }), deleted).page)).toEqual(["1"]);
  });

  it("stays deleted when only something about the deleted shape changed", () => {
    const deleted = edit(start, A, { 1: { isDeleted: true } });
    expect(visible(both(edit(deleted, A, { 1: { groupIds: ["g"] } }), start).page)).toEqual([]);
  });
});

it("gives a whole selection the same color when both sides changed it", () => {
  const start = page(...Array.from({ length: 20 }, (_, i) => shape(String(i + 10))));
  const paint = (device: number, strokeColor: string) => edit(start, device, Object.fromEntries(start.elements.map(({ id }) => [id, { strokeColor }])));
  const { page: merged, lost } = both(paint(A, "red"), paint(B, "blue"), start);
  expect(new Set(merged.elements.map(({ strokeColor }) => strokeColor)).size).toBe(1);
  expect(lost).toHaveLength(20);
});

it("keeps the arrows both sides attached to a box", () => {
  const start = page(shape("1"));
  const arrow = (device: number, id: string) => edit(start, device, { 1: { boundElements: [{ id, type: "arrow" }] }, [id]: { type: "arrow", points: [[0, 0]], startBinding: { elementId: "1" }, endBinding: null } });
  expect(get(both(arrow(A, "8"), arrow(B, "9")).page, "1").boundElements).toEqual([{ id: "8", type: "arrow" }, { id: "9", type: "arrow" }]);
});

it("gives what both sides drew places of their own in the order", () => {
  const start = page(shape("1", { index: "a1" }));
  const { page: merged } = both(edit(start, A, { 8: { index: "a2" } }), edit(start, B, { 9: { index: "a2" } }));
  expect(merged.elements.map(({ id }) => id)).toEqual(["1", "8", "9"]);
  const keys = merged.elements.map(({ index }) => index!);
  expect(new Set(keys).size).toBe(3);
  expect([...keys].sort()).toEqual(keys);
});

it("merges the background color", () => {
  const start = page();
  expect(both(edit(start, A, {}, "#eeeeee"), start).page.appState.viewBackgroundColor).toBe("#eeeeee");
  const twice = both(edit(edit(start, A, {}, "#eeeeee"), A, {}, "#dddddd"), edit(start, B, {}, "#aaaaaa")).page;
  expect(twice.appState.viewBackgroundColor).toBe("#dddddd");
});

it("merges pages from versions and programs that write no marks", () => {
  const start = page(shape("1"), shape("2"));
  const plain = (changed: PageFile): PageFile => {
    const { marks: _marks, ...rest } = changed;
    return rest;
  };
  const a = plain(edit(start, A, { 1: { x: 5 } }));
  const b = plain(edit(edit(start, B, { 2: { x: 7 } }), B, { 2: { x: 8 } }));
  const { page: merged } = both(a, b);
  expect([get(merged, "1").x, get(merged, "2").x]).toEqual([5, 8]);
  // A program that keeps the marks but doesn't know them: all of the shape counts as changed.
  const foreign = edit(start, A, { 1: { x: 5 } });
  const changed: PageFile = { ...foreign, elements: foreign.elements.map((element) => (element.id === "1" ? { ...element, strokeColor: "green", version: 30 } : element)) };
  expect(get(both(changed, edit(start, B, { 1: { strokeColor: "red" } })).page, "1").strokeColor).toBe("green");
});

it("says what the two sides disagree on only if both changed it since they last met", () => {
  const start = page(shape("1"));
  const a = edit(start, A, { 1: { x: 5 } });
  const b = edit(a, B, { 1: { x: 9 } });
  expect(both(a, b, a).lost).toEqual([]);
  expect(both(edit(a, A, { 1: { x: 6 } }), b, a).lost).toHaveLength(1);
});

describe("shapes that were deleted long ago", () => {
  const points = Array.from({ length: 300 }, (_, i) => [i, i % 7]);
  const start = page(shape("1", { type: "freedraw", points }), shape("2"));
  const erased = edit(edit(start, A, { 1: { strokeColor: "red" } }), A, { 1: { isDeleted: true } });
  const slim = withoutOldShapes(erased, Infinity);

  it("keep only what sync needs, and older versions of FolioDraw can still read them", () => {
    expect(JSON.stringify(slim.elements[0]).length).toBeLessThan(200);
    expect(slim.elements[1]).toBe(erased.elements[1]);
    expect(parsePage(JSON.stringify(slim)).elements).toHaveLength(2);
    expect(withoutOldShapes(slim, Infinity)).toBe(slim);
  });

  it("stay as they are until then, and if someone may still need them", () => {
    expect(withoutOldShapes(erased, 0)).toBe(erased);
    expect(withoutOldShapes(start, Infinity)).toBe(start);
    // Two devices cut the same stroke: the pieces that aren't shown could still be needed.
    const cut = (device: number, piece: string) => edit(start, device, { 1: { isDeleted: true, customData: { cutBy: piece } }, [piece]: { type: "freedraw", points, customData: { cut: { id: piece, of: "1", as: piece } } } });
    const { page: merged } = both(cut(A, "3"), cut(B, "4"));
    const hidden = merged.elements.find(({ id, isDeleted }) => id !== "1" && isDeleted)!;
    const after = withoutOldShapes(merged, Infinity);
    expect(get(after, hidden.id)).toBe(hidden);
    expect(get(after, "1").customData).toEqual(get(merged, "1").customData);
    expect(get(after, "1").points).toEqual([]);
  });

  it("stay small if another device still has all of it", () => {
    const { page: merged } = both(slim, erased);
    expect(merged).toEqual(slim);
    const untouched = edit(start, A, { 1: { isDeleted: true } });
    expect(both(withoutOldShapes(untouched, Infinity), untouched).page).toEqual(withoutOldShapes(untouched, Infinity));
    expect(visible(both(slim, start).page)).toEqual(["2"]);
  });

  it("come back whole if someone changed them without knowing", () => {
    const { page: merged } = both(slim, edit(start, B, { 1: { x: 70 } }));
    expect(get(merged, "1")).toMatchObject({ isDeleted: false, x: 70, points, strokeColor: "black" });
  });

  it("come back whole from an earlier version, and that wins against what others still have", () => {
    const back = updateMarks(slim, { ...slim, elements: restoreVersion(slim.elements, start.elements) }, B);
    expect(get(both(back, slim).page, "1")).toMatchObject({ isDeleted: false, points, strokeColor: "black" });
    expect(get(both(back, erased).page, "1")).toMatchObject({ isDeleted: false, points, strokeColor: "black" });
  });
});
