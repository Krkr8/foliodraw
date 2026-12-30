import { CaptureUpdateAction, convertToExcalidrawElements, mutateElement, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { flushSync } from "react-dom";

export const NOTE_COLORS = { Yellow: "#ffec99", Green: "#b2f2bb", Blue: "#a5d8ff", Pink: "#fcc2d7", Gray: "#e9ecef" };
export type NoteColor = keyof typeof NOTE_COLORS;

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

const WIDTH = 220;
const HEIGHT = 140;
/** So a new note doesn't hide the last one. */
const STEP = 28;

const between = (low: number, value: number, high: number) => Math.max(low, Math.min(value, high));
/** The first letter that has a direction decides, as in the text field. */
const isRightToLeft = (text: string) => /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(text);

/** The middle of what the window shows of an area. */
function place(api: ExcalidrawImperativeAPI, area: Area | null): { x: number; y: number } {
  const { scrollX, scrollY, zoom, width, height } = api.getAppState();
  let [left, top, right, bottom] = [-scrollX, -scrollY, width / zoom.value - scrollX, height / zoom.value - scrollY];
  if (area) {
    [left, right] = [Math.max(left, area.x), Math.min(right, area.x + area.width)];
    [top, bottom] = [Math.max(top, area.y), Math.min(bottom, area.y + area.height)];
  }
  let [x, y] = [(left + right - WIDTH) / 2, (top + bottom - HEIGHT) / 2];
  if (area) {
    x = between(area.x, x, area.x + area.width - WIDTH);
    y = between(area.y, y, area.y + area.height - HEIGHT);
  }
  const isTaken = () => api.getSceneElements().some((element) => element.type === "rectangle" && Math.abs(element.x - x) < 1 && Math.abs(element.y - y) < 1);
  while (isTaken()) [x, y] = [x + STEP, y + STEP];
  return { x, y };
}

/**
 * Puts a note on the canvas, with the cursor in it: an ordinary box with a
 * label. Left empty, it disappears again, unless someone writes on it by hand.
 */
export function addNote(host: HTMLElement, api: ExcalidrawImperativeAPI, color: NoteColor, area: Area | null) {
  const before = api.getAppState();
  const { activeTool, currentItemFontSize: fontSize, currentItemFontFamily: fontFamily } = before;
  const made = convertToExcalidrawElements([
    {
      type: "rectangle",
      ...place(api, area),
      width: WIDTH,
      height: HEIGHT,
      backgroundColor: NOTE_COLORS[color],
      fillStyle: "solid",
      strokeColor: "transparent",
      strokeWidth: 1,
      roughness: 0,
      label: { text: "x", textAlign: "left", verticalAlign: "top", fontSize, fontFamily, strokeColor: "#1e1e1e" },
    },
  ]);
  const box = made[0]!;
  // Excalidraw doesn't make labels without text, but it can edit them.
  const label = { ...(made[1] as ExcalidrawTextElement), text: "", originalText: "" };
  flushSync(() => {
    api.setActiveTool({ type: "selection" });
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), box, label],
      appState: { selectedElementIds: { [box.id]: true }, selectedGroupIds: {}, editingGroupId: null, selectedLinearElement: null },
      // Undo then takes the box and its text away together.
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    });
  });
  // Excalidraw begins to edit the selected box's label.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  const field = host.querySelector<HTMLTextAreaElement>("textarea.excalidraw-wysiwyg");
  if (field) watch(host, api, field, box, label.id, activeTool.type === "selection" ? null : activeTool);
}

function watch(host: HTMLElement, api: ExcalidrawImperativeAPI, field: HTMLTextAreaElement, box: ExcalidrawElement, labelId: string, tool: Parameters<ExcalidrawImperativeAPI["setActiveTool"]>[0] | null) {
  const listening = new AbortController();
  const find = (id: string) => api.getSceneElements().find((element) => element.id === id);

  /** Runs right before Excalidraw takes the text. */
  const leave = (keep = false) => {
    if (listening.signal.aborted) return;
    listening.abort();
    stopWatching();
    if (field.value.trim()) return;
    // Taken out, not marked as deleted: undo hasn't seen them yet, and would count that as a step.
    const others = api.getSceneElementsIncludingDeleted().filter(({ id }) => id !== labelId && (keep || id !== box.id));
    api.updateScene({
      elements: others.map((element) => (element.id === box.id ? newElementWith(element, { boundElements: null }) : element)),
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    });
  };
  const useTool = () => {
    if (tool && api.getAppState().activeTool.type === "selection") api.setActiveTool(tool);
  };

  const options = { capture: true, signal: listening.signal };
  addEventListener("keydown", (event) => event.target === field && (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) && leave(), options);
  addEventListener("blur", (event) => event.target === field && document.activeElement !== field && leave(), options);
  addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target as Element).matches?.("canvas.interactive") || !host.contains(event.target as Node)) return;
      const { offsetLeft, offsetTop, scrollX, scrollY, zoom } = api.getAppState();
      const [x, y] = [(event.clientX - offsetLeft) / zoom.value - scrollX, (event.clientY - offsetTop) / zoom.value - scrollY];
      const { x: left, y: top, width, height } = find(box.id) ?? box;
      const isOnNote = x >= left && x <= left + width && y >= top && y <= top + height;
      const writes = tool?.type === "freedraw";
      leave(isOnNote && writes);
      if (!writes) return;
      // Excalidraw would throw away a stroke that begins while it still edits the text.
      flushSync(() => field.blur());
      flushSync(useTool);
    },
    options,
  );

  let isRight = false;
  const stopWatching = api.onChange((_elements, state) => {
    if (state.editingTextElement?.id !== labelId) return;
    const label = find(labelId) as ExcalidrawTextElement | undefined;
    // Only as long as nobody chose something else.
    if (!label || label.textAlign !== (isRight ? "right" : "left") || isRightToLeft(field.value) === isRight) return;
    isRight = !isRight;
    mutateElement(label, { textAlign: isRight ? "right" : "left" });
  });
  const stopWaiting = api.onChange((_elements, state) => {
    if (state.editingTextElement) return;
    stopWaiting();
    leave();
    useTool();
  });
}
