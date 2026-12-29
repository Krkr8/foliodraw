import type { AppState } from "@excalidraw/excalidraw/types";

type Pen = Pick<AppState, "penDetected" | "penMode">;

const KEY = "pen";
let pen: Pen = (() => {
  try {
    const { penDetected = false, penMode = false } = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { penDetected, penMode };
  } catch {
    return { penDetected: false, penMode: false };
  }
})();

/** Excalidraw forgets the pen with every document, and the hand would draw until the pen first touches. */
export const rememberedPen = (): Pen => pen;

export function rememberPen({ penDetected, penMode }: Pen) {
  if (penDetected === pen.penDetected && penMode === pen.penMode) return;
  pen = { penDetected, penMode };
  localStorage.setItem(KEY, JSON.stringify(pen));
}
