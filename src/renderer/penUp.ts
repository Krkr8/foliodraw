let isDown = false;
let waiting: (() => void)[] = [];

const set = (down: boolean) => {
  isDown = down;
  if (down) return;
  const now = waiting;
  waiting = [];
  // Excalidraw hears of it first, so the stroke is finished by then.
  if (now.length) setTimeout(() => now.forEach((go) => go()));
};

/** Notices when a pen, finger or mouse button goes down and up. */
export function watchPen() {
  const listen = (type: string, action: (event: PointerEvent) => void) => addEventListener(type, action as (event: Event) => void, { capture: true, passive: true });
  listen("pointerdown", () => set(true));
  listen("pointerup", ({ buttons }) => set(buttons !== 0));
  listen("pointercancel", () => set(false));
  // It may have gone up outside the window.
  listen("pointermove", ({ buttons }) => isDown && !buttons && set(false));
  addEventListener("blur", () => set(false));
}

/** Waits until nobody is in the middle of a stroke. What others changed only shows up after it. */
export async function penUp(): Promise<void> {
  while (isDown) await new Promise<void>((go) => waiting.push(go));
}
