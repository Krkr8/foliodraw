/** This long without anyone doing anything. An unused PDF is closed by then, see `pdfPages.ts`. */
const QUIET_MS = 5000;
/** Between two times: the program code has to be prepared again afterwards, which makes the first moments of scrolling a little slower. */
const APART_MS = 30_000;

export interface Calm {
  /** Something went on that leaves a lot behind in memory. */
  worked(): void;
  /** Someone uses the app. Says if a pen, finger or button is down, when that may have changed. This runs for every movement of the pen. */
  touched(isHeld?: boolean): void;
}

/** Finds the moment for tidying up: after hard work, when nobody would notice a slow frame. */
export function createCalm(onCalm: () => void): Calm {
  let last = -Infinity;
  let before = -Infinity;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const look = () => {
    timer = undefined;
    const wait = held ? QUIET_MS : Math.max(last + QUIET_MS, before + APART_MS) - performance.now();
    if (wait > 0) return void (timer = setTimeout(look, wait));
    before = performance.now();
    onCalm();
  };
  return {
    worked() {
      last = performance.now();
      timer ??= setTimeout(look, QUIET_MS);
    },
    touched(isHeld = held) {
      held = isHeld;
      last = performance.now();
    },
  };
}

/** Only PDFs leave enough behind to be worth it: 240 MB with large scans, 30 MB in a full notebook. */
export const calm = createCalm(() => void window.folio.freeMemory());

/** Notices everything someone does in the window. */
export function watchForCalm() {
  const listen = (types: string[], action: (event: Event) => void) => {
    for (const type of types) addEventListener(type, action, { capture: true, passive: true });
  };
  listen(["pointerdown", "pointermove", "pointerup", "pointercancel"], (event) => calm.touched(event.type !== "pointercancel" && !!(event as PointerEvent).buttons));
  // Not every keyboard says which key it was, but what's typed arrives.
  listen(["wheel", "keydown", "input", "dragover"], () => calm.touched());
}
