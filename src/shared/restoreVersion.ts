import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

/**
 * The shapes that bring a page back to an earlier version. Everything that
 * changes gets a version above the current one, so sync takes it as the
 * newest edit.
 */
export function restoreVersion(current: readonly ExcalidrawElement[], old: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  const now = new Map(current.map((element) => [element.id, element]));
  const asNewest = (element: ExcalidrawElement, isDeleted: boolean): ExcalidrawElement => ({
    ...element,
    isDeleted,
    version: Math.max(element.version, now.get(element.id)?.version ?? 0) + 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    updated: Date.now(),
  });

  const restored = old.map((element) => {
    const existing = now.get(element.id);
    const same = existing?.version === element.version && existing.versionNonce === element.versionNonce;
    return same ? existing : asNewest(element, element.isDeleted);
  });
  const then = new Set(old.map((element) => element.id));
  const later = current.filter((element) => !then.has(element.id));
  return [...restored, ...later.map((element) => (element.isDeleted ? element : asNewest(element, true)))];
}
