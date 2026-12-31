import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { expect, it } from "vitest";
import { withFullEnds } from "../../src/renderer/editor/strokeEnds";

const stroke = (points: number[][], more: object = {}) => ({ id: "s", type: "freedraw", version: 3, versionNonce: 7, points, pressures: [], simulatePressure: true, ...more }) as unknown as ExcalidrawElement;
const pointsOf = (element: ExcalidrawElement) => (element as unknown as { points: number[][] }).points;

it("repeats the last point of a stroke, so its outline arrives there", () => {
  const [full] = withFullEnds([stroke([[0, 0], [10, 0], [30, 5]])]);
  expect(pointsOf(full!)).toEqual([[0, 0], [10, 0], ...Array(6).fill([30, 5])]);
  expect(full).toMatchObject({ version: 3, versionNonce: 7 });
});

it("repeats the pen's pressure too", () => {
  const [full] = withFullEnds([stroke([[0, 0], [30, 5]], { simulatePressure: false, pressures: [0.2, 0.6] })]);
  expect((full as unknown as { pressures: number[] }).pressures).toEqual([0.2, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6]);
});

it("leaves everything else as it is, and does nothing the second time", () => {
  const same = [
    stroke([[0, 0]]),
    stroke([[0, 0], [0.0001, 0.0001]]), // a dot
    stroke([]),
    { id: "r", type: "rectangle" } as unknown as ExcalidrawElement,
    { id: "l", type: "line", points: [[0, 0], [10, 10]] } as unknown as ExcalidrawElement,
    ...withFullEnds([stroke([[0, 0], [30, 5]])]),
  ];
  const again = withFullEnds(same);
  for (const [i, element] of same.entries()) expect(again[i]).toBe(element);
});

it("counts what's there already", () => {
  expect(pointsOf(withFullEnds([stroke([[0, 0], [30, 5], [30, 5], [30, 5]])])[0]!)).toHaveLength(7);
});
