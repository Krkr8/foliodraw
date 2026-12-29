import type { CDPSession, Page } from "@playwright/test";

const sessions = new WeakMap<Page, Promise<CDPSession>>();
const session = (page: Page) => {
  if (!sessions.has(page)) sessions.set(page, page.context().newCDPSession(page));
  return sessions.get(page)!;
};
const touches = new WeakMap<Page, Map<number, { x: number; y: number; id: number }>>();
const BUTTONS = { 0: "left", 1: "middle", 2: "right" } as const;

export interface PointerAt {
  x: number;
  y: number;
  id?: number;
  kind?: "pen" | "touch";
  button?: 0 | 1 | 2;
  buttons?: number;
  pressure?: number;
}

/** Sends pen and touch input through the browser itself, so it makes the real events. */
export async function sendPointer(page: Page, type: "down" | "move" | "up" | "cancel", at: PointerAt): Promise<void> {
  const cdp = await session(page);
  const { x, y, id = 1, kind = "pen" } = at;
  if (kind === "touch") {
    if (!touches.has(page)) touches.set(page, new Map());
    const active = touches.get(page)!;
    if (type === "up" || type === "cancel") active.delete(id);
    else active.set(id, { x, y, id });
    const event = { down: "touchStart", move: "touchMove", up: "touchEnd", cancel: "touchCancel" }[type] as "touchStart";
    await cdp.send("Input.dispatchTouchEvent", { type: event, touchPoints: [...active.values()] });
    return;
  }
  if (type === "cancel") {
    await page.evaluate(
      ([x, y]) => {
        const target = document.querySelector("canvas.interactive")!;
        target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1, pointerType: "pen", clientX: x, clientY: y }));
      },
      [x, y] as const,
    );
    return;
  }
  const button = at.button ?? 0;
  const buttons = at.buttons ?? (type === "up" ? 0 : { 0: 1, 1: 4, 2: 2 }[button]);
  await cdp.send("Input.dispatchMouseEvent", {
    type: ({ down: "mousePressed", move: "mouseMoved", up: "mouseReleased" } as const)[type],
    x,
    y,
    button: type === "move" ? "none" : BUTTONS[button],
    buttons,
    clickCount: type === "move" ? 0 : 1,
    pointerType: "pen",
    // Excalidraw takes exactly 0.5 for a device without pressure.
    force: at.pressure ?? (buttons ? 0.6 : 0),
  });
}

/** Moves a pen or finger along a line, from touching to lifting. */
export async function drag(page: Page, from: [number, number], to: [number, number], options: Omit<PointerAt, "x" | "y"> = {}) {
  await sendPointer(page, "down", { x: from[0], y: from[1], ...options });
  for (let i = 1; i <= 10; i++) {
    await sendPointer(page, "move", { x: from[0] + ((to[0] - from[0]) * i) / 10, y: from[1] + ((to[1] - from[1]) * i) / 10, ...options });
  }
  await sendPointer(page, "up", { x: to[0], y: to[1], ...options, buttons: 0 });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}
