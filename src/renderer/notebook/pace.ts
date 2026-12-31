/** In canvas units a second; a page is about 1,100 high. Slower than this, Excalidraw keeps up with full pages. */
const FAST = 1500;
/** Steps in a row that make it scrolling: a jump is only one. */
const STEPS = 4;
/** A longer pause between two steps, and they don't belong together. */
const PAUSE_MS = 400;
/** This long without moving, and it's over. */
const REST_MS = 60;

export interface Pace {
  /** The view's top is somewhere else now. */
  moved(top: number): void;
  isFast(): boolean;
  /** Fast scrolling ends here, for example because a pen touched the page. */
  stop(): void;
}

/** Runs once Excalidraw has drawn what it was just given. */
export const afterDrawing = (action: () => void) => void requestAnimationFrame(() => requestAnimationFrame(action));

/**
 * Tells fast scrolling from reading on and from jumps, and says when it ends.
 * A computer that can't keep up only makes a few steps a second, and must not
 * be taken for one where nobody scrolls: it needs this the most.
 */
export function createPace(onRest: () => void, afterFrames: (action: () => void) => void = afterDrawing): Pace {
  let steps: { time: number; top: number }[] = [];
  let isFast = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    clearTimeout(timer);
    steps = [];
    if (!isFast) return;
    isFast = false;
    onRest();
  };
  const speed = () => {
    let way = 0;
    for (const [i, { top }] of steps.entries()) if (i) way += Math.abs(top - steps[i - 1]!.top);
    return way / ((steps.at(-1)!.time - steps[0]!.time) / 1000);
  };
  return {
    moved(top) {
      const time = performance.now();
      const last = steps.at(-1);
      if (last && time - last.time > PAUSE_MS) steps = [];
      const step = { time, top };
      steps = [...steps.slice(1 - STEPS), step];
      if (steps.length === STEPS) {
        if (!isFast) isFast = speed() > FAST;
        else if (speed() < FAST / 2) return stop();
      }
      if (!isFast) return;
      clearTimeout(timer);
      // After a long frame, the next step may only be waiting for its turn.
      timer = setTimeout(() => afterFrames(() => steps.at(-1) === step && stop()), REST_MS);
    },
    isFast: () => isFast,
    stop,
  };
}
