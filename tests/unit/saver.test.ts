import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSaver } from "../../src/renderer/editor/saver";
import type { PageFile } from "../../src/shared/types";

const page = (n: number) => ({ n }) as unknown as PageFile;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const written: PageFile[] = [];
  const states: string[] = [];
  let answer: () => Promise<void> = async () => {};
  const saver = createSaver({
    write: (page) => {
      written.push(page);
      return answer();
    },
    onState: (state) => states.push(state),
  });
  return { saver, written, states, answerWith: (next: () => Promise<void>) => (answer = next) };
}

it("writes once after many quick changes, with the last page", async () => {
  const { saver, written, states } = setup();
  for (let n = 1; n <= 10; n++) {
    saver.changed(page(n));
    await vi.advanceTimersByTimeAsync(50);
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(written).toEqual([page(10)]);
  expect(states.at(-1)).toBe("saved");
});

it("saves at least every few seconds during steady writing", async () => {
  const { saver, written } = setup();
  for (let n = 1; n <= 100; n++) {
    saver.changed(page(n));
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(written.length).toBeGreaterThanOrEqual(2);
});

it("writes once more when something changes during a write", async () => {
  const { saver, written, answerWith } = setup();
  let finish = () => {};
  answerWith(() => new Promise((done) => (finish = done)));
  saver.changed(page(1));
  await vi.advanceTimersByTimeAsync(1000);
  saver.changed(page(2));
  saver.changed(page(3));
  await vi.advanceTimersByTimeAsync(5000);
  expect(written).toEqual([page(1)]); // never two at once
  answerWith(async () => {});
  finish();
  await vi.advanceTimersByTimeAsync(1000);
  expect(written).toEqual([page(1), page(3)]);
});

it("flush writes at once and waits for a write that is under way", async () => {
  const { saver, written, answerWith } = setup();
  let finish = () => {};
  answerWith(() => new Promise((done) => (finish = done)));
  saver.changed(page(1));
  await vi.advanceTimersByTimeAsync(1000);
  saver.changed(page(2));
  let flushed = false;
  const flushing = saver.flush().then(() => (flushed = true));
  await vi.advanceTimersByTimeAsync(0);
  expect(flushed).toBe(false);
  answerWith(async () => {});
  finish();
  await flushing;
  expect(written).toEqual([page(1), page(2)]);
});

it("flush does nothing when all is saved", async () => {
  const { saver, written } = setup();
  await saver.flush();
  expect(written).toEqual([]);
});

it("tries again every 5 seconds after a failure, with the newest page", async () => {
  const { saver, written, states, answerWith } = setup();
  answerWith(() => Promise.reject(new Error("disk full")));
  saver.changed(page(1));
  await vi.advanceTimersByTimeAsync(1000);
  expect(states.at(-1)).toBe("failed");
  await expect(saver.flush()).rejects.toThrow("disk full");
  answerWith(async () => {});
  saver.changed(page(2));
  await vi.advanceTimersByTimeAsync(5000);
  expect(written.at(-1)).toEqual(page(2));
  expect(states.at(-1)).toBe("saved");
});
