import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCalm } from "../../src/renderer/calm";

let times: number[];
let calm: ReturnType<typeof createCalm>;
beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  times = [];
  calm = createCalm(() => times.push(performance.now() / 1000));
});
afterEach(() => vi.useRealTimers());
const wait = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

it("speaks up once, five seconds after the hard work", () => {
  calm.worked();
  wait(2);
  calm.worked();
  wait(60);
  expect(times).toEqual([7]);
});

it("waits until nobody does anything", () => {
  calm.worked();
  for (let i = 0; i < 10; i++) {
    wait(3);
    calm.touched();
  }
  expect(times).toEqual([]);
  wait(5);
  expect(times).toEqual([35]);
});

it("stays quiet when there was no hard work", () => {
  calm.touched();
  wait(60);
  expect(times).toEqual([]);
});

it("leaves half a minute between two times", () => {
  calm.worked();
  wait(6);
  calm.worked();
  wait(60);
  calm.worked();
  wait(60);
  expect(times).toEqual([5, 35, 71]);
});

it("waits as long as a pen or a finger is held down", () => {
  calm.worked();
  calm.touched(true);
  wait(60);
  calm.touched(); // a key, with the pen still down
  wait(60);
  expect(times).toEqual([]);
  calm.touched(false);
  wait(60);
  expect(times).toEqual([125]);
});
