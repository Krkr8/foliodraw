import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPageImages, type PageImages, type Region, type WantedPage } from "../../src/renderer/pdf/pageImages";

interface Job {
  id: string;
  region: Region;
  aborted: boolean;
  done(): Promise<void>;
  fail(): Promise<void>;
}
let jobs: Job[];
let ready: number;
let penDown: boolean;
let closed: string[];
let images: PageImages;
const make = (options: { budget?: number; spare?: number; mostPixels?: number } = {}) =>
  createPageImages({
    draw: (id, region, signal) =>
      new Promise((resolve, reject) => {
        const image = { width: region.width, height: region.height, close: () => closed.push(id) } as unknown as ImageBitmap;
        const settle = async (action: () => void) => (action(), void (await vi.advanceTimersByTimeAsync(0)));
        const job: Job = { id, region, aborted: false, done: () => settle(() => resolve(image)), fail: () => settle(() => reject(new Error("broken"))) };
        jobs.push(job);
        signal.addEventListener("abort", () => {
          job.aborted = true;
          reject(signal.reason);
        });
      }),
    onReady: () => ready++,
    mayDraw: () => !penDown,
    ...options,
  });
beforeEach(() => {
  vi.useFakeTimers();
  [jobs, ready, penDown, closed] = [[], 0, false, []];
  images = make();
});
afterEach(() => {
  images.close();
  vi.useRealTimers();
});

const [width, height] = [800, 1000];
const all = { x: 0, y: 0, width, height };
const shown = (id: string, part: WantedPage["part"] = all): WantedPage => ({ id, width, height, part });
const near = (id: string): WantedPage => ({ id, width, height, part: null });
const started = () => jobs.map(({ id }) => id);
const scales = (id: string) => images.picturesOf(id).map(({ scale }) => scale);

it("draws one page at a time: the ones in view first, then the ones near them", async () => {
  images.want([shown("b"), shown("c"), near("a"), near("d")], 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(started()).toEqual(["b"]);
  expect(jobs[0]!.region).toEqual({ scale: 1, x: 0, y: 0, width: 800, height: 1000 });
  for (const job of ["b", "c", "a", "d"]) {
    expect(jobs.at(-1)!.id).toBe(job);
    await jobs.at(-1)!.done();
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(started()).toEqual(["b", "c", "a", "d"]);
  expect(ready).toBe(4);
  expect(images.picturesOf("c")).toMatchObject([{ x: 0, y: 0, scale: 1 }]);
});

it("keeps the old picture until the sharp one is ready, and waits until the zoom stands still", async () => {
  images.want([shown("a")], 1);
  await vi.advanceTimersByTimeAsync(0);
  await jobs[0]!.done();
  for (const unit of [1.1, 1.3, 1.6, 2]) {
    images.want([shown("a")], unit);
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(jobs).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(jobs).toHaveLength(2);
  expect(jobs[1]!.region).toMatchObject({ scale: 2, width: 1600, height: 2000 });
  expect(scales("a")).toEqual([1]);
  await jobs[1]!.done();
  expect(scales("a")).toEqual([2]);
  expect(closed).toEqual(["a"]);
});

it("draws a page without any picture at once, even while zooming", async () => {
  images.want([shown("a")], 1);
  images.want([shown("a")], 1.1);
  await vi.advanceTimersByTimeAsync(0);
  expect(started()).toEqual(["a"]);
  images.want([shown("a")], 1.2);
  expect(jobs[0]!.aborted).toBe(false); // better than nothing
});

it("stops working on pages that left the view", async () => {
  images.want([shown("a"), near("b")], 1);
  await vi.advanceTimersByTimeAsync(0);
  images.want([shown("x"), near("y")], 1);
  expect(jobs[0]!.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(started()).toEqual(["a", "x"]);
  expect(images.failed.size).toBe(0);
});

it("starts nothing while the pen is down", async () => {
  penDown = true;
  images.want([shown("a")], 1);
  await vi.advanceTimersByTimeAsync(500);
  expect(jobs).toEqual([]);
  penDown = false;
  images.wake();
  await vi.advanceTimersByTimeAsync(0);
  expect(started()).toEqual(["a"]);
});

it("never keeps more than the budget, and drops what was wanted longest ago", async () => {
  const page = width * height * 4;
  images.close();
  images = make({ budget: 3.5 * page });
  for (const id of ["a", "b", "c", "d", "e"]) {
    images.want([shown(id)], 1);
    await vi.advanceTimersByTimeAsync(0);
    await jobs.at(-1)!.done();
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(["a", "b", "c", "d", "e"].filter((id) => images.picturesOf(id).length)).toEqual(["c", "d", "e"]);
  expect(closed).toEqual(["a", "b"]);
  // Neighbors aren't worth throwing away what's in view.
  images.want([shown("e"), shown("d"), shown("c"), near("b")], 1);
  await vi.advanceTimersByTimeAsync(200);
  expect(jobs).toHaveLength(5);
});

it("keeps only a few pages nobody is near to, although there's room for more near ones", async () => {
  const page = width * height * 4;
  images.close();
  images = make({ budget: 6 * page, spare: 2 * page });
  const settle = async () => {
    for (let before = -1; before !== jobs.length; ) {
      before = jobs.length;
      await vi.advanceTimersByTimeAsync(200);
      await jobs.at(-1)!.done();
    }
  };
  for (const id of ["a", "b", "c", "d"]) {
    images.want([shown(id)], 1);
    await settle();
  }
  const kept = () => ["a", "b", "c", "d", "e", "f", "g", "h"].filter((id) => images.picturesOf(id).length);
  expect(kept()).toEqual(["b", "c", "d"]);
  images.want([shown("e"), near("f"), near("g"), near("h")], 1);
  await settle();
  expect(kept()).toEqual(["c", "d", "e", "f", "g", "h"]);
});

it("goes on drawing ahead after more pages than fit in the budget", async () => {
  const page = width * height * 4;
  images.close();
  images = make({ budget: 4 * page });
  const id = (number: number) => `p${number}`;
  for (let number = 1; number <= 12; number++) {
    images.want([shown(id(number)), near(id(number + 1)), near(id(number - 1))], 1);
    // The page that comes into view is always there already, except for the first.
    if (number > 1) expect(images.picturesOf(id(number)), id(number)).toHaveLength(1);
    for (;;) {
      const before = jobs.length;
      await vi.advanceTimersByTimeAsync(200);
      if (jobs.at(-1)) await jobs.at(-1)!.done();
      if (jobs.length === before) break;
    }
    const inMemory = [...new Set(started())].filter((id) => images.picturesOf(id).length);
    expect(inMemory.length).toBeLessThanOrEqual(4);
  }
});

it("draws only the part in view when the whole page would be too large", async () => {
  images.close();
  images = make({ mostPixels: 800 * 1000 });
  const part = { x: 200, y: 300, width: 200, height: 100 };
  images.want([shown("a", part)], 4);
  await vi.advanceTimersByTimeAsync(0);
  expect(jobs[0]!.region).toEqual({ scale: 1, x: 0, y: 0, width: 800, height: 1000 });
  await jobs[0]!.done();
  await vi.advanceTimersByTimeAsync(200);
  const { region } = jobs[1]!;
  expect(region.scale).toBe(4);
  expect(region.x).toBeLessThan(800);
  expect(region.x + region.width).toBeGreaterThan(1600);
  expect(region.width * region.height).toBeLessThan(4 * 800 * 400);
  await jobs[1]!.done();
  expect(scales("a")).toEqual([1, 4]);

  // A little further it's still enough, much further it isn't.
  images.want([shown("a", { ...part, x: 210 })], 4);
  await vi.advanceTimersByTimeAsync(500);
  expect(jobs).toHaveLength(2);
  images.want([shown("a", { ...part, x: 500 })], 4);
  await vi.advanceTimersByTimeAsync(500);
  expect(jobs).toHaveLength(3);
  expect(scales("a")).toEqual([1, 4]);
  await jobs[2]!.done();

  // From further away, the whole page is sharp by itself.
  images.want([shown("a")], 1);
  await vi.advanceTimersByTimeAsync(500);
  expect(scales("a")).toEqual([1]);
});

it("remembers what can't be drawn, goes on with the others, and tries again when asked", async () => {
  images.want([shown("a"), shown("b")], 1);
  await vi.advanceTimersByTimeAsync(0);
  await jobs[0]!.fail();
  expect([...images.failed]).toEqual(["a"]);
  expect(ready).toBe(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(started()).toEqual(["a", "b"]);
  await jobs[1]!.done();
  images.retry();
  await vi.advanceTimersByTimeAsync(200);
  expect(started()).toEqual(["a", "b", "a"]);
  await jobs[2]!.done();
  expect(images.failed.size).toBe(0);
});

it("frees everything when it's closed", async () => {
  images.want([shown("a"), shown("b")], 1);
  await vi.advanceTimersByTimeAsync(0);
  await jobs[0]!.done();
  await vi.advanceTimersByTimeAsync(0);
  images.close();
  expect(jobs[1]!.aborted).toBe(true);
  expect(closed).toEqual(["a"]);
  expect(images.picturesOf("a")).toEqual([]);
});

it("lets go of every picture, also the one being drawn, and draws them again when they're wanted", async () => {
  images.want([shown("a"), shown("b")], 1);
  await jobs[0]!.done();
  images.forget();
  expect(images.picturesOf("a")).toEqual([]);
  expect(closed).toEqual(["a"]);
  expect(jobs[1]!.aborted).toBe(true);
  images.want([shown("a"), shown("b")], 1);
  await jobs[2]!.done();
  await jobs[3]!.done();
  expect([scales("a"), scales("b")]).toEqual([[1], [1]]);
});
