import { expect, it } from "vitest";
import { keepDeleted } from "../../src/shared/keepDeleted";

type Shapes = Parameters<typeof keepDeleted>[0];
const shape = (id: string, extra: object = {}) => ({ id, version: 3, versionNonce: 7, isDeleted: false, updated: 1, index: "a1", ...extra });

it("marks shapes that vanished as deleted, with a higher version", () => {
  const kept = keepDeleted([shape("a"), shape("b")] as unknown as Shapes, [shape("b")] as unknown as Shapes);
  expect(kept.map(({ id, isDeleted }) => [id, isDeleted])).toEqual([["b", false], ["a", true]]);
  expect(kept[1]!.version).toBe(4);
  expect(kept[1]!.updated).toBeGreaterThan(1);
});
it("leaves shapes alone that were already deleted", () => {
  const gone = shape("a", { isDeleted: true });
  expect(keepDeleted([gone] as unknown as Shapes, [])).toEqual([gone]);
});
it("returns the same list when nothing vanished", () => {
  const now = [shape("a"), shape("b")] as unknown as Shapes;
  expect(keepDeleted([shape("a")] as unknown as Shapes, now)).toBe(now);
});
