import { expect, it } from "vitest";
import { mergeHeads } from "../../src/shared/stamped";
import type { PageHead } from "../../src/shared/types";

const head = (changes: Partial<PageHead>): PageHead => ({ format: 1, id: "p", docId: "d", position: { v: "a0", n: 1, d: "a" }, deleted: { v: false, n: 1, d: "a" }, ...changes });

it("takes the newest of each detail, and the same one in either order", () => {
  const a = head({ position: { v: "a5", n: 3, d: "a" }, paper: { v: "dots", n: 2, d: "a" } });
  const b = head({ position: { v: "a7", n: 2, d: "b" }, deleted: { v: true, n: 2, d: "b" }, paper: { v: "lines", n: 2, d: "b" } });
  const both = head({ position: a.position, deleted: b.deleted, paper: b.paper });
  expect(mergeHeads(a, b)).toEqual(both);
  expect(mergeHeads(b, a)).toEqual(both);
});
