import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { EraserIcon } from "../icons";
import "./pen.css";

/** Erases while it's held with the other hand, for pens without a working button. */
export function HoldEraser({ api, side }: { api: ExcalidrawImperativeAPI; side: "left" | "right" }) {
  const [shown, setShown] = useState(false);
  const [held, setHeld] = useState(false);
  const penDown = useRef(false);
  const letGo = useRef(false);

  const back = () => {
    letGo.current = false;
    if (api.getAppState().activeTool.type === "eraser") api.setActiveTool({ type: "freedraw" });
  };
  const release = () => {
    setHeld(false);
    // In the middle of erasing, finish that first.
    if (penDown.current) letGo.current = true;
    else back();
  };

  useEffect(
    () =>
      api.onChange((_elements, { penDetected, activeTool }) => {
        setShown((shown) => penDetected && (activeTool.type === "freedraw" || (shown && activeTool.type === "eraser")));
      }),
    [api],
  );
  useEffect(() => {
    const watch = (event: PointerEvent) => {
      if (event.pointerType !== "pen") return;
      penDown.current = event.type === "pointerdown";
      if (!penDown.current && letGo.current) requestAnimationFrame(back); // after Excalidraw has erased
    };
    const types = ["pointerdown", "pointerup", "pointercancel"] as const;
    for (const type of types) addEventListener(type, watch, true);
    return () => {
      for (const type of types) removeEventListener(type, watch, true);
    };
  }, [api]);

  if (!shown) return null;
  return (
    <button
      className={`hold-eraser hold-eraser-${side}`}
      aria-label="Hold to erase"
      title="Hold to erase"
      aria-pressed={held}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setHeld(true);
        letGo.current = false;
        api.setActiveTool({ type: "eraser" });
      }}
      onLostPointerCapture={release}
      onContextMenu={(event) => event.preventDefault()}
    >
      <EraserIcon />
    </button>
  );
}
