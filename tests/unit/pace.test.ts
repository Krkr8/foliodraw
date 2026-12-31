import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPace } from "../../src/renderer/notebook/pace";

let frame: number;
let rests: number;
let pace: ReturnType<typeof createPace>;

beforeEach(() => {
  vi.useFakeTimers();
  [frame, rests] = [16, 0];
  pace = createPace(
    () => rests++,
    (action) => setTimeout(action, 2 * frame),
  );
});
afterEach(() => vi.useRealTimers());

/** Scrolls for a while and says after how many milliseconds it was fast. */
function scroll(speed: number, ms: number) {
  const fast: number[] = [];
  for (let t = 0; t <= ms; t += frame) {
    pace.moved((speed * t) / 1000);
    if (pace.isFast()) fast.push(t);
    vi.advanceTimersByTime(frame);
  }
  return fast;
}

it("is fast after a moment of quick scrolling, and not while reading on", () => {
  const down = scroll(5000, 800);
  expect(down[0]).toBeLessThanOrEqual(64);
  expect(down.length).toBeGreaterThan(40);
  pace.stop();
  expect(scroll(-5000, 800).length).toBeGreaterThan(40);
  pace.stop();
  expect(scroll(700, 2000)).toEqual([]);
});

it("notices it also when the computer can't keep up", () => {
  frame = 200;
  expect(scroll(5000, 4000).length).toBeGreaterThan(15);
  expect(rests).toBe(0);
});

it("ends a moment after the scrolling does", () => {
  scroll(5000, 800);
  expect(pace.isFast()).toBe(true);
  vi.advanceTimersByTime(110);
  expect(pace.isFast()).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(rests).toBe(1);
});

it("ends when it gets slow", () => {
  scroll(5000, 800);
  expect(scroll(300, 400).length).toBeLessThan(10);
  expect(rests).toBe(1);
});

it("ends at once when it's told to, and says so", () => {
  pace.stop();
  expect(rests).toBe(0);
  scroll(5000, 800);
  pace.stop();
  expect(pace.isFast()).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(rests).toBe(1);
});

it("doesn't take a jump or a few turns of the wheel for scrolling", () => {
  pace.moved(0);
  vi.advanceTimersByTime(5000);
  pace.moved(100_000);
  expect(pace.isFast()).toBe(false);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(200);
    pace.moved(100_000 + i * 120);
    expect(pace.isFast()).toBe(false);
  }
});
