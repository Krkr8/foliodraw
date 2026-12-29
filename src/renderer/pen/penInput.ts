import type { ExcalidrawImperativeAPI, NormalizedZoomValue } from "@excalidraw/excalidraw/types";
import { createPartialEraser } from "./partialEraser";

export interface PenOptions {
  sideButtonErases: boolean;
  fingerScrolls: boolean;
  partialErase: boolean;
  eraserSize: number;
}

/** `PointerEvent.button` for a pen's eraser end. Excalidraw erases with it and then goes back to the last tool. */
const ERASER_BUTTON = 5;
const ERASER_BUTTONS = 32;
const SIDE_BUTTONS = 2 | 4;
const TIP = 1;
/** Touches this soon after writing are the resting hand. */
const PALM_MS = 500;
const SETTLE_MS = 300;
// Excalidraw's own limits, which it doesn't export.
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 30;

type Point = { x: number; y: number };

const ours = new WeakSet<Event>();

/**
 * Adds to Excalidraw what it doesn't do with pens and fingers itself: the side
 * button erases, the eraser can remove parts of strokes, and fingers only move the page while a drawing tool is active.
 * It sees the events before Excalidraw does.
 */
export function attachPenInput(host: HTMLElement, api: ExcalidrawImperativeAPI, options: () => PenOptions): () => void {
  const cleanup = new AbortController();
  const listen = <K extends keyof WindowEventMap>(type: K, handler: (event: WindowEventMap[K]) => void) =>
    addEventListener(type, handler, { capture: true, signal: cleanup.signal });
  const onCanvas = (event: Event) => host.contains(event.target as Node) && (event.target as Element).matches?.("canvas.interactive");
  const stop = (event: Event) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };

  /** Erases parts of strokes. Excalidraw's own eraser, for whole shapes, stays out of it then. */
  const eraser = createPartialEraser(host, api, () => options().eraserSize);
  const cutsStrokes = () => options().partialErase && api.getAppState().activeTool.type === "eraser";

  // --- The pen ---

  let pen: "up" | "writing" | "erasing" = "up";
  let lastPen = -Infinity;
  let lastEvent: PointerEvent | null = null;

  /** Sends Excalidraw an event as if it came from the pen's eraser end. */
  const send = (type: "pointerdown" | "pointerup", like: PointerEvent, target: EventTarget) => {
    const { clientX, clientY, pointerId, pressure } = like;
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX,
      clientY,
      pointerId,
      pressure,
      isPrimary: true,
      pointerType: "pen",
      button: ERASER_BUTTON,
      buttons: type === "pointerdown" ? ERASER_BUTTONS : 0,
    });
    ours.add(event);
    target.dispatchEvent(event);
  };
  const stopErasing = (like: PointerEvent) => {
    pen = "up";
    if (eraser.active) eraser.end();
    else send("pointerup", like, host.querySelector("canvas.interactive") ?? host);
  };

  const onPen = (event: PointerEvent) => {
    lastEvent = event;
    const touching = event.type !== "pointerup" && event.type !== "pointercancel" && ((event.buttons & TIP) !== 0 || event.pressure > 0);
    if (touching) {
      lastPen = performance.now();
      dropFingers(); // whatever is on the screen now is the hand
    }

    if (pen === "erasing") {
      if (!touching) {
        stop(event);
        stopErasing(event);
      } else if (eraser.active) {
        stop(event);
        eraser.move(event);
      } else if (event.type === "pointerdown") {
        stop(event); // the tip or the other button, while already erasing
      }
      return;
    }
    if (pen === "writing") {
      // A button pressed in the middle of a stroke doesn't cut the stroke off.
      if (!touching) pen = "up";
      return;
    }
    const side = (event.buttons & SIDE_BUTTONS) !== 0 && options().sideButtonErases;
    const end = (event.buttons & ERASER_BUTTONS) !== 0;
    const pressed = event.type === "pointerdown";
    if (!onCanvas(event) || !(side || (end && options().partialErase) || (pressed && cutsStrokes()))) {
      if (touching && pressed) pen = "writing";
      return;
    }
    if (touching) {
      stop(event);
      pen = "erasing";
      if (options().partialErase) eraser.start(event);
      else send("pointerdown", event, event.target!);
    } else if (pressed) {
      stop(event); // pressed while hovering: wait until the pen touches
    }
  };

  // --- Fingers ---

  // With a pen, Excalidraw counts the resting hand as a finger: the page jumps
  // or the stroke is cut off. So while drawing with a pen, fingers never reach it.
  const drawingWithPen = () => {
    const { penMode, activeTool } = api.getAppState();
    return penMode && (activeTool.type === "freedraw" || activeTool.type === "eraser");
  };
  /** Fingers that move the page. The resting hand isn't among them. */
  const fingers = new Map<number, Point>();
  /** Touches Excalidraw doesn't get to see. */
  const hidden = new Set<number>();
  /** Where the page and the fingers were when a finger was last added or lifted. */
  let grip: { zoom: number; distance: number; scene: Point } | null = null;
  let view = { scrollX: 0, scrollY: 0, zoom: 1 };
  let settle: ReturnType<typeof setTimeout> | undefined;

  const measure = () => {
    const [a, b] = [...fingers.values()] as [Point, Point?];
    const { offsetLeft, offsetTop } = api.getAppState();
    const center = b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a;
    return { x: center.x - offsetLeft, y: center.y - offsetTop, distance: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 };
  };
  const takeGrip = () => {
    if (!fingers.size) {
      grip = null;
      return;
    }
    const { x, y, distance } = measure();
    grip = { zoom: view.zoom, distance, scene: { x: x / view.zoom - view.scrollX, y: y / view.zoom - view.scrollY } };
  };
  /** Keeps the point that was between the fingers between them. */
  const follow = (event: PointerEvent) => {
    if (eraser.active) {
      eraser.move(event);
      return;
    }
    if (!grip || (fingers.size === 1 && !options().fingerScrolls)) return;
    const { x, y, distance } = measure();
    const zoom = grip.distance ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (grip.zoom * distance) / grip.distance)) : grip.zoom;
    const zooming = zoom !== view.zoom;
    view = { zoom, scrollX: x / zoom - grip.scene.x, scrollY: y / zoom - grip.scene.y };
    api.updateScene({
      appState: {
        scrollX: view.scrollX,
        scrollY: view.scrollY,
        zoom: { value: zoom as NormalizedZoomValue },
        // Strokes are stretched while zooming and drawn sharply afterwards, as Excalidraw does.
        shouldCacheIgnoreZoom: zooming || api.getAppState().shouldCacheIgnoreZoom,
      },
    });
    if (!zooming) return;
    clearTimeout(settle);
    settle = setTimeout(() => api.updateScene({ appState: { shouldCacheIgnoreZoom: false } }), SETTLE_MS);
  };
  const dropFingers = () => {
    fingers.clear();
    grip = null;
  };

  const onTouch = (event: PointerEvent) => {
    const { pointerId, clientX: x, clientY: y } = event;
    if (event.type === "pointerdown") {
      if (!onCanvas(event)) return;
      const { penMode } = api.getAppState();
      const erases = !penMode && cutsStrokes(); // without a pen, one finger is the eraser
      const drawing = drawingWithPen() || erases;
      if (!drawing && pen === "up") return;
      stop(event);
      hidden.add(pointerId);
      const hand = pen !== "up" || performance.now() - lastPen < PALM_MS;
      if (hand || !drawing || fingers.size === 2) return;
      if (!fingers.size) {
        const { scrollX, scrollY, zoom } = api.getAppState();
        view = { scrollX, scrollY, zoom: zoom.value };
      }
      fingers.set(pointerId, { x, y });
      takeGrip();
      if (fingers.size === 2) eraser.end();
      else if (erases) eraser.start(event);
      return;
    }
    if (!hidden.has(pointerId)) return;
    stop(event);
    if (event.type === "pointermove") {
      if (!fingers.has(pointerId)) return;
      fingers.set(pointerId, { x, y });
      follow(event);
      return;
    }
    hidden.delete(pointerId);
    if (!fingers.delete(pointerId)) return;
    eraser.end();
    takeGrip();
  };

  // --- The mouse ---

  let space = false; // held to move the page
  listen("keydown", (event) => void (event.code === "Space" && (space = true)));
  listen("keyup", (event) => void (event.code === "Space" && (space = false)));

  const onMouse = (event: PointerEvent) => {
    if (event.type === "pointerdown") {
      if (event.button !== 0 || space || !onCanvas(event) || !cutsStrokes()) return;
      eraser.start(event);
    } else if (!eraser.active) {
      return;
    } else if (event.type === "pointermove" && event.buttons & 1) {
      eraser.move(event);
    } else {
      eraser.end();
    }
    stop(event);
  };

  const onPointer = (event: PointerEvent) => {
    if (ours.has(event)) return;
    if (event.pointerType === "pen") onPen(event);
    else if (event.pointerType === "touch") onTouch(event);
    else onMouse(event);
  };
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) listen(type, onPointer);

  // The side button and a hand resting for long would also open the right-click menu.
  listen("contextmenu", (event) => {
    const { pointerType } = event as PointerEvent;
    if (onCanvas(event) && ((pointerType === "pen" && options().sideButtonErases) || (pointerType === "touch" && drawingWithPen()))) stop(event);
  });
  // Without this, switching to another window while erasing would leave the eraser on.
  listen("blur", (event) => {
    if (event.target !== window) return;
    dropFingers();
    hidden.clear();
    space = false;
    if (pen === "erasing" && lastEvent) stopErasing(lastEvent);
    eraser.end();
  });

  return () => {
    eraser.end();
    clearTimeout(settle);
    cleanup.abort();
  };
}
