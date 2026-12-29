import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { describe, expect, it } from "vitest";
import { inOrder, orderKeys } from "../../src/shared/orderKeys";

const shape = (id: string, index: string | null, extra: object = {}) => ({ id, index, version: 4, isDeleted: false, ...extra }) as unknown as ExcalidrawElement;
const isRising = (keys: readonly (string | null)[]) => keys.every((key, i) => i === 0 || keys[i - 1]! < key!);

describe("orderKeys", () => {
  it("keeps keys that fit and fills in the others", () => {
    const keys = orderKeys([null, "a1", null, null, "a2", "a0", null]);
    expect([keys[1], keys[4]]).toEqual(["a1", "a2"]);
    expect(isRising(keys)).toBe(true);
    expect(orderKeys(["a0", "a1"])).toEqual(["a0", "a1"]);
    expect(orderKeys([])).toEqual([]);
  });
  it("starts over if a key isn't a real one", () => {
    expect(isRising(orderKeys(["a0", "?", null, "a4"]))).toBe(true);
  });
});

describe("inOrder", () => {
  it("sorts by key without changing versions", () => {
    const deleted = shape("gone", "a1", { isDeleted: true });
    const sorted = inOrder([shape("a", "a0"), shape("b", "a2"), deleted]);
    expect(sorted.map(({ id }) => id)).toEqual(["a", "gone", "b"]);
    expect(sorted[1]).toBe(deleted);
  });
  it("puts shapes without a key after the one before them", () => {
    const sorted = inOrder([shape("b", "a2"), shape("new", null), shape("a", "a0"), shape("c", "a3")]);
    expect(sorted.map(({ id }) => id)).toEqual(["a", "b", "new", "c"]);
    expect(isRising(sorted.map(({ index }) => index))).toBe(true);
    expect(sorted.every(({ version }) => version === 4)).toBe(true);
  });
  it("tells shapes with the same key apart, the same way everywhere", () => {
    const [x, y] = [shape("x", "a1"), shape("y", "a1")];
    expect(inOrder([x, y])).toEqual(inOrder([y, x]));
    expect(isRising(inOrder([y, x]).map(({ index }) => index))).toBe(true);
  });
});
