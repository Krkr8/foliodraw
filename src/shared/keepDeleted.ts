import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

/**
 * Excalidraw marks deleted shapes, but loading a file onto the canvas drops
 * the old ones without a trace. This adds them back, marked as deleted, so
 * other devices learn about it.
 */
export function keepDeleted(before: readonly ExcalidrawElement[], now: readonly ExcalidrawElement[]): readonly ExcalidrawElement[] {
  const ids = new Set(now.map((element) => element.id));
  const vanished = before.filter((element) => !ids.has(element.id));
  if (vanished.length === 0) return now;
  const marked = vanished.map((element) =>
    element.isDeleted
      ? element
      : { ...element, isDeleted: true, version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() },
  );
  return [...now, ...marked];
}
