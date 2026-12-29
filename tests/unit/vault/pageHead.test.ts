import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readHead } from "../../../src/main/vault/pageHead";
import { DamagedPage } from "../../../src/shared/checkPage";

let folder: string;
let file: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "foliodraw-head-"));
  file = join(folder, "p1.json");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const stamp = <T>(v: T) => ({ v, n: 1, d: "a" });
const folio = { format: 1, id: "p1", docId: "d1", position: stamp("a0"), deleted: stamp(false), size: stamp({ width: 794, height: 1123 }), paper: stamp(null) };
const stroke = (i: number) => ({ id: `s${i}`, type: "freedraw", x: i, y: i, points: Array.from({ length: 40 }, (_, k) => [k, k]) });
const elements = Array.from({ length: 5000 }, (_, i) => stroke(i));

it("reads the details of a full page without reading its strokes", async () => {
  await writeFile(file, JSON.stringify({ type: "excalidraw", folio, elements, appState: {}, files: {} }));
  const handle = await open(file);
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const read = vi.spyOn(prototype, "read");
  const readFile = vi.spyOn(prototype, "readFile");
  expect(await readHead(file)).toEqual(folio);
  const bytes = (await Promise.all(read.mock.results.map(({ value }) => value))).reduce((sum, { bytesRead }) => sum + bytesRead, 0);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(64 * 1024);
  expect(readFile).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it("reads everything if another program put the strokes first", async () => {
  await writeFile(file, JSON.stringify({ type: "excalidraw", elements, folio }, null, 2));
  expect(await readHead(file)).toEqual(folio);
});

it.each([
  ["half a file", '{"type":"excalidraw","folio":{"format":1'],
  ["no details", JSON.stringify({ type: "excalidraw", elements: [] })],
  ["a missing position", JSON.stringify({ folio: { ...folio, position: undefined }, elements: [] })],
  ["a size of nothing", JSON.stringify({ folio: { ...folio, size: stamp({ width: 0, height: 10 }) }, elements: [] })],
  ["an unknown paper", JSON.stringify({ folio: { ...folio, paper: stamp("squares") }, elements: [] })],
])("notices %s", async (_name, text) => {
  await writeFile(file, text);
  await expect(readHead(file)).rejects.toThrow(DamagedPage);
});
