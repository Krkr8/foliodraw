import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { describe, expect, it } from "vitest";
import { layout, PAGE_GAP, pagesOf, shift, slotAt } from "../../src/shared/strip";
import type { PageHead, PageSize } from "../../src/shared/types";

const A4 = { width: 794, height: 1123 };
const head = (id: string, size: PageSize = A4): PageHead => ({ format: 1, id, docId: "d", position: { v: id, n: 1, d: "a" }, deleted: { v: false, n: 1, d: "a" }, size: { v: size, n: 1, d: "a" } });
const shape = (id: string, x: number, y: number, extra: object = {}) =>
  ({ id, type: "rectangle", x, y, width: 100, height: 100, angle: 0, isDeleted: false, version: 1, versionNonce: 1, containerId: null, frameId: null, ...extra }) as unknown as ExcalidrawElement;
const slots = layout([head("1"), head("2"), head("3", { width: 1123, height: 794 })]);

it("puts pages below each other, centered on each other", () => {
  expect(slots).toEqual([
    { id: "1", x: -397, y: 0, ...A4 },
    { id: "2", x: -397, y: 1123 + PAGE_GAP, ...A4 },
    { id: "3", x: -561.5, y: 2 * (1123 + PAGE_GAP), width: 1123, height: 794 },
  ]);
});

it("finds the nearest page", () => {
  const at = (y: number) => slotAt(slots, y).id;
  expect([-5000, 0, 1123, 1123 + 11, 1123 + 13, 2270 + 11, 2270 + 13, 99999].map(at)).toEqual(["1", "1", "1", "1", "2", "2", "3", "3"]);
});

it("shifts to the strip and back without changing anything", () => {
  const shapes = Array.from({ length: 1000 }, (_, i) => shape(`${i}`, Math.round(Math.random() * 9000 - 2000) / 10 + 0, Math.round(Math.random() * 12000) / 10, { version: i }));
  for (const slot of slots) {
    const there = shift(shapes, slot, "strip");
    expect(there[0]).toMatchObject({ x: shapes[0]!.x + slot.x, y: shapes[0]!.y + slot.y, version: 0 });
    expect(shift(there, slot, "page")).toEqual(shapes);
  }
});

describe("the page of a shape", () => {
  const pageOf = (id: string, ...shapes: ExcalidrawElement[]) => pagesOf(shapes, slots).get(id);
  it("is the one its center is on", () => {
    expect(pageOf("a", shape("a", 0, 1123 - 70))).toBe("1");
    expect(pageOf("a", shape("a", 0, 1123 - 30))).toBe("2");
    expect(pageOf("a", shape("a", 0, 1123 + 5 - 50))).toBe("1"); // in the gap
    expect(pageOf("a", shape("a", -3000, 1600))).toBe("2"); // far to the left
  });
  it("uses the middle of a stroke, wherever it was started", () => {
    const points = [[0, 0], [10, -400]];
    expect(pageOf("a", shape("a", 0, 1300, { type: "freedraw", width: 10, height: 400, points }))).toBe("1");
    expect(pageOf("a", shape("a", 0, 1300, { type: "arrow", width: 10, height: 400, points: [[0, 0], [10, 400]] }))).toBe("2");
  });
  it("stays the same when it's turned", () => {
    expect(pageOf("a", shape("a", 0, 1000, { height: 200, angle: 1.5 }))).toBe("1");
  });
  it("follows the box of a label and the frame around a shape", () => {
    const frame = shape("frame", 0, 100, { type: "frame", height: 1000 });
    const box = shape("box", 0, 1200, { frameId: "frame" });
    const label = shape("label", 0, 1200, { type: "text", containerId: "box" });
    expect([...pagesOf([frame, box, label], slots).values()]).toEqual(["1", "1", "1"]);
    expect(pageOf("box", box, label)).toBe("2"); // its frame is gone
    expect(pageOf("label", { ...box, isDeleted: true }, { ...label, y: 100 })).toBe("1");
  });
  it("copes with shapes that contain each other", () => {
    expect(pageOf("a", shape("a", 0, 0, { frameId: "b" }), shape("b", 0, 0, { frameId: "a" }))).toBe("1");
  });
});
