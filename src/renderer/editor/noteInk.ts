import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { flushSync } from "react-dom";
import { inkOn, noteUnder } from "./notes";

/** Excalidraw's buttons and menu entries for what else should mean the writing too. */
const BUTTONS = ["deleteSelectedElements", "duplicateSelection", "copy", "cut"].map((name) => `[data-testid="${name}"]`).join() + ', .App-menu [aria-label="Delete"], .App-menu [aria-label^="Duplicate"], .App-bottom-bar [aria-label="Delete"], .App-bottom-bar [aria-label^="Duplicate"]';

/** A tap is never quite still. Only further than this, in pixels, taking hold of the writing means the note. */
const TAP = 6;

/**
 * What's written on a note goes where the note goes. It isn't grouped with it:
 * Excalidraw's eraser would take the whole note along with one stroke.
 * Instead, the writing is selected with the note for as long as something is
 * done to both. So Excalidraw does the moving, and one step undoes it.
 */
export function attachNoteInk(host: HTMLElement, api: ExcalidrawImperativeAPI): () => void {
  const cleanup = new AbortController();
  const listen = <K extends keyof WindowEventMap>(type: K, handler: (event: WindowEventMap[K]) => void) =>
    addEventListener(type, handler, { capture: true, signal: cleanup.signal });
  /** Strokes that are only selected because their note is. */
  let along: string[] = [];
  /** What was selected before the pointer went down; null while it's up or once the writing is selected. */
  let pressed: { before: Readonly<Record<string, true>>; adds: boolean; x: number; y: number } | null = null;

  const choose = (selectedElementIds: Record<string, true>, selectedGroupIds: Readonly<Record<string, boolean>> = api.getAppState().selectedGroupIds) =>
    flushSync(() => api.updateScene({ appState: { selectedElementIds, selectedGroupIds }, captureUpdate: CaptureUpdateAction.EVENTUALLY }));

  /** The note a stroke is on, if someone just took hold of that stroke without having selected it before. */
  const noteHeld = (before: Readonly<Record<string, true>>) => {
    const [only, ...others] = Object.keys(api.getAppState().selectedElementIds);
    return only && !others.length && !before[only] ? noteUnder(only, api.getSceneElements()) : undefined;
  };
  const takeAlong = (note?: string) => {
    let chosen = { ...api.getAppState().selectedElementIds };
    const elements = api.getSceneElements();
    let groups: Record<string, true> | undefined;
    if (note) {
      const group = elements.find(({ id }) => id === note)!.groupIds.at(-1);
      const together = group ? elements.filter(({ groupIds }) => groupIds.includes(group)).map(({ id }) => id) : [note];
      chosen = Object.fromEntries(together.map((id) => [id, true as const]));
      if (group) groups = { [group]: true };
    }
    const ink = inkOn(new Set(Object.keys(chosen)), elements).filter((id) => !chosen[id]);
    if (!ink.length) return;
    along = [...along, ...ink];
    choose({ ...chosen, ...Object.fromEntries(ink.map((id) => [id, true as const])) }, groups);
  };
  const letGo = () => {
    if (!along.length) return;
    const chosen = { ...api.getAppState().selectedElementIds };
    for (const id of along) delete chosen[id];
    along = [];
    choose(chosen);
  };
  /** After Excalidraw is done with the event. */
  const letGoSoon = () => setTimeout(letGo);

  listen("pointerdown", (event) => {
    pressed = null;
    const isOnCanvas = host.contains(event.target as Node) && (event.target as Element).matches?.("canvas.interactive");
    if (isOnCanvas && event.isPrimary && api.getAppState().activeTool.type === "selection") pressed = { before: api.getAppState().selectedElementIds, adds: event.shiftKey, x: event.clientX, y: event.clientY };
  });
  listen("pointermove", (event) => {
    if (!pressed || !event.isPrimary) return;
    const { selectedElementIds, selectedElementsAreBeingDragged, resizingElement, isResizing, isRotating, editingTextElement } = api.getAppState();
    const count = Object.keys(selectedElementIds).length;
    // With nothing selected, this draws a selection box.
    if (!count || resizingElement || isResizing || isRotating || editingTextElement) return void (pressed = null);
    // With several things selected, only Excalidraw knows whether a corner of them is held. It tells once it drags.
    if (!selectedElementsAreBeingDragged && (count > 1 || pressed.adds)) return;
    const note = noteHeld(pressed.before);
    if (note && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < TAP) return;
    takeAlong(note);
    pressed = null;
  });
  const up = () => {
    pressed = null;
    if (along.length) letGoSoon();
  };
  listen("pointerup", up);
  listen("pointercancel", up);

  listen("keydown", (event) => {
    if ((event.target as Element).matches?.("input, textarea, select, [contenteditable]") || api.getAppState().editingTextElement || api.getAppState().openDialog) return;
    const withControl = event.ctrlKey || event.metaKey;
    const moves = event.key.startsWith("Arrow") && !withControl && !event.altKey;
    const deletes = (event.key === "Delete" || event.key === "Backspace") && !withControl;
    // Excalidraw cuts right here, not when the cut event comes.
    const others = withControl && ["d", "x"].includes(event.key.toLowerCase());
    if (!moves && !deletes && !others) return;
    takeAlong();
    letGoSoon();
  });
  const act = (event: Event) => {
    if (event.type === "click" ? !(event.target as Element).closest?.(BUTTONS) || !host.contains(event.target as Node) : (event.target as Element).matches?.("input, textarea")) return;
    takeAlong();
    letGoSoon();
  };
  listen("click", act);
  listen("copy", act);
  listen("cut", act);

  return () => cleanup.abort();
}
