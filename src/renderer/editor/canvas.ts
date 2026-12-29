import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** Where a page is shown: a whiteboard's whole canvas, or a notebook page's part of it. Positions are the page's own. */
export interface Canvas {
  /** The page's shapes, also those deleted while it was open. */
  elements(): readonly ExcalidrawElement[];
  background(): string;
  state(): AppState;
  files(): BinaryFiles;
  addFiles(files: BinaryFileData[]): void;
  /** Makes shapes from elsewhere fit this canvas, where every id can be used once. */
  adopt(elements: readonly ExcalidrawElement[]): readonly ExcalidrawElement[];
  show(elements: readonly ExcalidrawElement[], background: string, canUndo: boolean): void;
}

export const wholeCanvas = (api: ExcalidrawImperativeAPI): Canvas => ({
  elements: () => api.getSceneElementsIncludingDeleted(),
  background: () => api.getAppState().viewBackgroundColor,
  state: () => api.getAppState(),
  files: () => api.getFiles(),
  addFiles: (files) => api.addFiles(files),
  adopt: (elements) => elements,
  show: (elements, viewBackgroundColor, canUndo) =>
    api.updateScene({ elements, appState: { viewBackgroundColor }, captureUpdate: canUndo ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER }),
});
