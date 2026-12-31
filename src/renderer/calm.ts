/** This long without anyone doing anything. An unused PDF is closed by then, see `pdfPages.ts`. */
const QUIET_MS = 5000;
/** Between two times: the program code has to be prepared again afterwards, which makes the first moments of scrolling a little slower. */
const APART_MS = 30_000;

export interface Calm {
  /** Something went on that leaves a lot behind in memory. */
  worked(): void;
  /** Someone uses the app. This runs for every movement of the pen. */
  touched(): void;
}

/** Finds the moment for tidying up: after hard work, when nobody would notice a slow frame. */
export function createCalm(onCalm: () => void): Calm {
  let last = -Infinity;
  let before = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const look = () => {
    timer = undefined;
    const wait = Math.max(last + QUIET_MS, before + APART_MS) - Date.now();
    if (wait > 0) return void (timer = setTimeout(look, wait));
    before = Date.now();
    onCalm();
  };
  return {
    worked() {
      last = Date.now();
      timer ??= setTimeout(look, QUIET_MS);
    },
    touched() {
      last = Date.now();
    },
  };
}

/** Only PDFs leave enough behind to be worth it: 240 MB with large scans, 30 MB in a full notebook. */
export const calm = createCalm(() => void window.folio.freeMemory());

/** Notices everything someone does in the window. */
export function watchForCalm() {
  for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown"]) addEventListener(type, calm.touched, { capture: true, passive: true });
}
