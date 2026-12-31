import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { expect, it } from "vitest";
import { updateMarks } from "../../src/shared/marks";
import { mergePages } from "../../src/shared/mergePages";
import { restoreVersion } from "../../src/shared/restoreVersion";
import type { PageFile } from "../../src/shared/types";
import { edit, get, label, page, shape, visible } from "./merging";

/** After a change to merging, run more of them: `SEEDS=2000 npx vitest run tests/unit/mergeRandom`. */
const SEEDS = Number(process.env.SEEDS ?? 60);
const FIRST = Number(process.env.SEED ?? 1);

/** Always the same numbers for the same seed (mulberry32). */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, below: (n: number) => Math.floor(next() * n), of: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
}

interface Device {
  number: number;
  page: PageFile;
  earlier: PageFile[];
}

/** Everyone gives their page to everyone, until nobody learns anything new. Returns how often that took. */
function settle(devices: Device[]): number {
  for (let round = 1; ; round++) {
    const pages = devices.map(({ page }) => page);
    for (const device of devices) for (const other of pages) device.page = mergePages(device.page, other).page;
    if (devices.every(({ page }, i) => page === pages[i])) return round;
    if (round > 10) throw new Error("they never agree");
  }
}

function run(seed: number) {
  const { next, below, of } = random(seed);
  const start = page(shape("s1", { index: "a1" }), shape("s2", { index: "a2", boundElements: [{ id: "t", type: "text" }] }), label("t", "s2", "label", { index: "a3" }));
  const devices = [11, 22, 33].map((number): Device => ({ number, page: start, earlier: [start] }));
  const deleted = new Set<string>();
  const added = new Set(["s1", "s2", "t"]);
  let ids = 0;
  const edits = 3 * (seed % 10 ? 5 + below(40) : 200);

  for (let i = 0; i < edits; i++) {
    const device = of(devices);
    const shown = visible(device.page);
    const change = (changes: Record<string, object>, background?: string) => void (device.page = edit(device.page, device.number, changes, background));
    const add = (more: object = {}) => {
      const id = `n${++ids}`;
      added.add(id);
      return { [id]: { index: `b${below(9)}`, ...more } };
    };
    const what = below(shown.length ? 16 : 1);
    const id = shown.length ? of(shown) : "";
    device.earlier.push(device.page);
    if (what <= 2) change(add(what ? { type: "freedraw", points: [[0, 0], [below(50), 1]] } : {}));
    else if (what === 3) change(Object.fromEntries(shown.filter(() => next() < 0.3).map((id) => [id, { x: below(1000) }])));
    else if (what === 4) change({ [id]: { x: below(1000), width: below(1000) } });
    else if (what === 5) change({ [id]: { strokeColor: of(["red", "green", "blue"]) } });
    else if (what === 6) change({ [id]: get(device.page, id).type === "text" ? { text: `text ${i}`, width: i } : { opacity: below(100) } });
    else if (what === 7) change(Object.fromEntries(shown.slice(0, 3).map((id) => [id, { groupIds: [`g${i}`] }])));
    else if (what === 8) {
      // A label is deleted with its box.
      const gone = [id, ...((get(device.page, id).boundElements as { id: string; type: string }[] | null) ?? []).filter(({ type }) => type === "text").map(({ id }) => id)];
      for (const id of gone) deleted.add(id);
      change(Object.fromEntries(gone.filter((id) => get(device.page, id)).map((id) => [id, { isDeleted: true }])));
    } else if (what === 9 && get(device.page, id).type === "freedraw") {
      deleted.add(id);
      const cut = { id: `cut${i}`, of: id };
      const pieces = Array.from({ length: below(3) }, () => {
        const [piece] = Object.entries(add({ type: "freedraw", points: [[0, 0]] }))[0]!;
        deleted.add(piece); // another cut can hide it
        return [piece, { type: "freedraw", points: [[0, 0]], index: get(device.page, id).index, customData: { cut: { ...cut, as: piece } } }] as const;
      });
      change({ ...Object.fromEntries(pieces), [id]: { isDeleted: true, customData: { ...(get(device.page, id).customData as object), cutBy: cut.id } } });
    } else if (what === 10) change({}, of(["#111111", "#222222", "#333333"]));
    else if (what === 11) change({ [id]: { boundElements: [...((get(device.page, id).boundElements as object[] | null) ?? []), { id: `n${ids + 1}`, type: "arrow" }] }, ...add({ type: "arrow", points: [[0, 0]], startBinding: { elementId: id }, endBinding: null }) });
    else if (what === 12) {
      // Undo of a deletion, or going back to an earlier version.
      const gone = device.page.elements.filter(({ isDeleted, customData }) => isDeleted && !customData);
      if (gone.length) change({ [of(gone).id]: { isDeleted: false } });
    } else if (what === 13 && next() < 0.2) {
      const old = of(device.earlier.slice(-10));
      for (const { id } of device.page.elements) if (!old.elements.some((element) => element.id === id && !element.isDeleted)) deleted.add(id);
      device.page = updateMarks(device.page, { ...device.page, elements: restoreVersion(device.page.elements, old.elements) as readonly ExcalidrawElement[] }, device.number);
    } else if (next() < 0.5) device.page = mergePages(device.page, of(devices).page).page;
  }

  const [a, b, c] = devices.map(({ page }) => page) as [PageFile, PageFile, PageFile];
  expect(mergePages(a, b).page, "in either order").toEqual(mergePages(b, a).page);
  settle(devices);
  for (const { page } of devices) expect(page, "the same everywhere").toEqual(devices[0]!.page);
  // In another order, and with other ones first.
  const others = [c, a, b].map((page, i): Device => ({ number: i, page, earlier: [] }));
  others[0]!.page = mergePages(others[0]!.page, others[2]!.page).page;
  settle(others);
  expect(visible(others[0]!.page), "the same shapes whatever comes first").toEqual(visible(devices[0]!.page));
  const there = new Set(visible(devices[0]!.page));
  expect([...added].filter((id) => !there.has(id) && !deleted.has(id)), "nothing lost").toEqual([]);
}

it(`ends with the same page on three devices, ${SEEDS} times`, { timeout: 600_000 }, () => {
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
    try {
      run(seed);
    } catch (error) {
      throw new Error(`Seed ${seed}: ${(error as Error).message}`, { cause: error });
    }
  }
});
