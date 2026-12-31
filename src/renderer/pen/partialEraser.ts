import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { splitStroke, type Point } from "./splitStroke";

export interface PartialEraser {
  readonly active: boolean;
  start(event: PointerEvent): void;
  move(event: PointerEvent): void;
  /** Turns everything since `start` into one step to undo. */
  end(): void;
}

const erasing = new WeakSet<ExcalidrawImperativeAPI>();
/** True while parts of strokes are being erased. Nothing else may move shapes then: the eraser remembers where they were. */
export const isErasing = (api: ExcalidrawImperativeAPI) => erasing.has(api);

const newer = <T extends ExcalidrawElement>(element: T, changes: Partial<T>): T => ({
  ...element,
  ...changes,
  version: element.version + 1,
  versionNonce: Math.floor(Math.random() * 2 ** 31),
  updated: Date.now(),
});

interface Cut {
  id: string;
  /** The stroke it was made in. */
  of: string;
}

/**
 * Notes where pieces come from. When two devices erase parts of one stroke,
 * merging shows the pieces of one cut and not both. See `mergePages.ts`.
 */
const withCut = (pieces: ExcalidrawFreeDrawElement[], cut: Cut) =>
  pieces.map((piece) => ({ ...piece, customData: { ...piece.customData, cut: { id: cut.id, of: cut.of, as: piece.id }, cutBy: undefined } }));

/** Erases the touched parts of handwriting and leaves everything else alone. `size` is a radius in screen pixels. */
export function createPartialEraser(host: HTMLElement, api: ExcalidrawImperativeAPI, size: () => number): PartialEraser {
  let ring: HTMLElement | null = null;
  let frame = 0;
  /** Where the eraser went since the last frame, starting with its position then. */
  let path: Point[] = [];
  /** The strokes as they were at the start, by id. */
  let originals = new Map<string, ExcalidrawElement>();
  /** Pieces made since the start. */
  let pieces = new Set<string>();

  const toScene = (x: number, y: number): Point => {
    const { offsetLeft, offsetTop, scrollX, scrollY, zoom } = api.getAppState();
    return [(x - offsetLeft) / zoom.value - scrollX, (y - offsetTop) / zoom.value - scrollY];
  };
  const showRing = ({ clientX, clientY }: PointerEvent) => {
    if (!ring) {
      ring = document.createElement("div");
      ring.className = "eraser-ring";
      ring.style.width = ring.style.height = `${2 * size()}px`;
      host.append(ring);
    }
    ring.style.translate = `calc(${clientX}px - 50%) calc(${clientY}px - 50%)`;
  };

  /** Cuts one stroke. A piece that's cut again keeps its id, or every movement would leave a deleted shape in the file. */
  const cut = (stroke: ExcalidrawFreeDrawElement, radius: number): ExcalidrawElement[] | null => {
    const left = splitStroke(stroke, path, radius);
    if (!left) return null;
    if (pieces.has(stroke.id)) {
      const [first, ...others] = left;
      const rest = withCut(others, stroke.customData!.cut as Cut);
      for (const { id } of rest) pieces.add(id);
      return first ? [newer(stroke, { ...first, id: stroke.id, index: stroke.index, version: stroke.version, customData: stroke.customData }), ...rest] : [];
    }
    originals.set(stroke.id, stroke);
    for (const { id } of left) pieces.add(id);
    const id = crypto.randomUUID();
    return [newer<ExcalidrawElement>(stroke, { isDeleted: true, customData: { ...stroke.customData, cutBy: id } }), ...withCut(left, { id, of: stroke.id })];
  };

  const erase = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const radius = size() / api.getAppState().zoom.value;
    let changed = false;
    const elements = api.getSceneElementsIncludingDeleted().flatMap((element) => {
      if (element.type !== "freedraw" || element.isDeleted || element.locked) return element;
      const result = cut(element, radius);
      if (!result) return element;
      changed = true;
      return result;
    });
    path = path.slice(-1);
    if (changed) api.updateScene({ elements, captureUpdate: CaptureUpdateAction.EVENTUALLY });
  };

  return {
    get active() {
      return ring !== null;
    },
    start(event) {
      erasing.add(api);
      originals = new Map();
      pieces = new Set();
      path = [toScene(event.clientX, event.clientY)];
      showRing(event);
      erase();
    },
    move(event) {
      if (!ring) return;
      showRing(event);
      const steps = event.getCoalescedEvents();
      for (const { clientX, clientY } of steps.length ? steps : [event]) path.push(toScene(clientX, clientY));
      frame ||= requestAnimationFrame(erase);
    },
    end() {
      if (!ring) return;
      erase();
      ring.remove();
      ring = null;
      erasing.delete(api);
      if (!originals.size) return;
      const after = api.getSceneElementsIncludingDeleted();
      // Excalidraw leaves shapes out of the undo step that are already on the
      // canvas but in no earlier step, so go back to the start for a moment.
      const before = after.filter(({ id }) => !pieces.has(id)).map((element) => originals.get(element.id) ?? element);
      api.updateScene({ elements: before, captureUpdate: CaptureUpdateAction.EVENTUALLY });
      api.updateScene({ elements: after, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    },
  };
}
