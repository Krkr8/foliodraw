import { expect, it } from "vitest";
import { restoreVersion } from "../../src/shared/restoreVersion";

type Shapes = Parameters<typeof restoreVersion>[0];
const shape = (id: string, version: number, extra: object = {}) => ({ id, version, versionNonce: version, isDeleted: false, x: 0, updated: 1, ...extra });
const restore = (current: object[], old: object[]) => restoreVersion(current as Shapes, old as Shapes);

it("brings shapes back above their current version", () => {
  const [a] = restore([shape("a", 9, { x: 50 })], [shape("a", 3, { x: 10 })]);
  expect(a).toMatchObject({ id: "a", x: 10, version: 10, isDeleted: false });
});
it("brings deleted shapes back", () => {
  expect(restore([shape("a", 5, { isDeleted: true })], [shape("a", 4)])).toMatchObject([{ version: 6, isDeleted: false }]);
});
it("marks shapes that didn't exist then as deleted", () => {
  expect(restore([shape("a", 1), shape("new", 2)], [shape("a", 1)])).toMatchObject([{ id: "a" }, { id: "new", version: 3, isDeleted: true }]);
});
it("doesn't touch shapes that didn't change", () => {
  const current = [shape("a", 1), shape("gone", 4, { isDeleted: true })];
  const restored = restore(current, [shape("a", 1)]);
  expect(restored[0]).toBe(current[0]);
  expect(restored[1]).toBe(current[1]);
});
it("brings back shapes the page no longer has at all", () => {
  expect(restore([], [shape("a", 3)])).toMatchObject([{ id: "a", version: 4, isDeleted: false }]);
});
