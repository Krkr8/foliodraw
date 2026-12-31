import type { ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";
import { describe, expect, it } from "vitest";
import { withFullEnds } from "../../src/renderer/editor/strokeEnds";
import { splitStroke } from "../../src/renderer/pen/splitStroke";

const stroke = (points: [number, number][], changes: object = {}) => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return {
    id: "original",
    type: "freedraw",
    x: 0,
    y: 0,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    angle: 0,
    strokeColor: "#1971c2",
    strokeWidth: 2,
    groupIds: ["g"],
    frameId: null,
    isDeleted: false,
    version: 7,
    points,
    pressures: points.map((_, i) => i / Math.max(1, points.length - 1)),
    simulatePressure: false,
    lastCommittedPoint: null,
    ...changes,
  } as unknown as ExcalidrawFreeDrawElement;
};
const line = stroke(Array.from({ length: 101 }, (_, i) => [i, 0]));
const sparse = stroke([[0, 0], [100, 0]]);
const dot = stroke([[0, 0], [0.0001, 0.0001]]);
const startX = (e?: ExcalidrawFreeDrawElement) => e!.x + e!.points[0]![0];
const endX = (e?: ExcalidrawFreeDrawElement) => e!.x + e!.points.at(-1)![0];

describe("splitStroke", () => {
  it("cuts the middle", () => {
    const [a, b, ...more] = splitStroke(line, [[50, -5], [50, 5]], 5)!;
    expect(more).toEqual([]);
    expect(startX(a)).toBe(0);
    expect(endX(a)).toBeCloseTo(45, 3);
    expect(startX(b)).toBeCloseTo(55, 3);
    expect(endX(b)).toBe(100);
    expect(b!.pressures[0]).toBeCloseTo(0.55, 3);
    expect(b!.pressures).toHaveLength(b!.points.length);
  });

  it("leaves a missed stroke alone", () => expect(splitStroke(line, [[50, 40], [50, 60]], 5)).toBeNull());

  it("shortens an end without leaving crumbs", () => {
    const pieces = splitStroke(line, [[5, 0]], 5.001)!;
    expect(pieces).toHaveLength(1);
    expect(startX(pieces[0])).toBeCloseTo(10, 1);
  });

  it("removes a stroke that's covered completely", () => expect(splitStroke(line, [[-10, 0], [110, 0]], 5)).toEqual([]));

  it("erases a covered dot, and only then", () => {
    expect(splitStroke(dot, [[0, 0]], 5)).toEqual([]);
    expect(splitStroke(stroke([[0, 0]]), [[-20, 0], [20, 0]], 5)).toEqual([]);
    expect(splitStroke(dot, [[20, 0]], 5)).toBeNull();
  });

  it("catches a fast swipe between points", () => {
    const pieces = splitStroke(sparse, [[50, -50], [50, 50]], 2)!;
    expect(pieces).toHaveLength(2);
    expect(endX(pieces[0])).toBeCloseTo(48, 3);
    expect(startX(pieces[1])).toBeCloseTo(52, 3);
  });

  it("handles rotated strokes", () => {
    // Turned by 90° around its middle, the line runs from (50, -50) to (50, 50).
    const turned = { ...line, angle: Math.PI / 2 } as ExcalidrawFreeDrawElement;
    const pieces = splitStroke(turned, [[40, 0], [60, 0]], 5)!;
    expect(pieces).toHaveLength(2);
    expect(pieces.map(({ angle }) => angle)).toEqual([0, 0]);
    expect([pieces[0]!.x, pieces[0]!.y]).toEqual([expect.closeTo(50, 5), expect.closeTo(-50, 5)]);
    expect(pieces[0]!.height).toBeCloseTo(45, 3);
    expect(splitStroke(turned, [[10, 0]], 5)).toBeNull();
  });

  it("handles strokes drawn to the left and up", () => {
    const back = stroke([[0, 0], [-100, -20]], { x: 200, y: 100 });
    const [a, b] = splitStroke(back, [[150, 60], [150, 120]], 2)!;
    expect([a!.x, a!.y]).toEqual([200, 100]);
    expect(endX(b)).toBeCloseTo(100, 5);
    expect(b!.points[0]).toEqual([0, 0]);
    expect(b!.width).toBeCloseTo(48, 0);
  });

  it("keeps style and origin", () => {
    const [a, b] = splitStroke(line, [[50, 0]], 5)!;
    expect(a).toMatchObject({ strokeColor: "#1971c2", groupIds: ["g"], customData: { splitFrom: "original" }, isDeleted: false });
    expect(new Set([a!.id, b!.id, "original"]).size).toBe(3);
    const [again] = splitStroke(a!, [[20, 0]], 5)!;
    expect(again!.customData?.splitFrom).toBe("original");
  });

  it("makes pieces that end where they were cut, also after they're read again", () => {
    const [left] = splitStroke(line, [[50, 0]], 5)!;
    expect(withFullEnds([left!])).toEqual([left]);
    expect(left!.pressures).toHaveLength(left!.points.length);
  });

  it("works without pressures", () => {
    const mouse = stroke([[0, 0], [100, 0]], { pressures: [], simulatePressure: true });
    expect(splitStroke(mouse, [[50, 0]], 5)!.map(({ pressures }) => pressures)).toEqual([[], []]);
  });
});
