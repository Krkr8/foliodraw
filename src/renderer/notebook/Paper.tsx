import { useImperativeHandle, useRef, type Ref } from "react";
import type { Slot } from "../../shared/strip";
import { drawPaper, type PaperLook } from "./drawPaper";
import type { Look } from "./look";
import "./notebook.css";

export interface PaperHandle {
  /** Draws right away: Excalidraw draws its canvas in the same moment, and the two must not drift apart. */
  draw(slots: readonly Slot[], view: Look, look: PaperLook): void;
}

/** The pages themselves, on a canvas behind Excalidraw's. */
export function Paper({ ref }: { ref: Ref<PaperHandle> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useImperativeHandle(ref, () => ({
    draw(slots, view, look) {
      const element = canvas.current;
      if (!element) return;
      const scale = window.devicePixelRatio;
      const [width, height] = [Math.round(view.width * scale), Math.round(view.height * scale)];
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
        element.style.width = `${view.width}px`;
        element.style.height = `${view.height}px`;
      }
      drawPaper(element.getContext("2d", { alpha: false })!, slots, view, scale, look);
    },
  }));
  return <canvas ref={canvas} className="paper" aria-hidden />;
}
