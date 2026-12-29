import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

type Reference = { elementId: string };

/** Copies of shapes with other ids, and with everything that refers to them changed too. The rest stays the same object. */
export function withIds(elements: readonly ExcalidrawElement[], ids: ReadonlyMap<string, string>): ExcalidrawElement[] {
  const other = (id: string) => ids.get(id) ?? id;
  return elements.map((element) => {
    const changes: Record<string, unknown> = {};
    if (ids.has(element.id)) changes.id = other(element.id);
    if (element.frameId && ids.has(element.frameId)) changes.frameId = other(element.frameId);
    if (element.boundElements?.some(({ id }) => ids.has(id))) changes.boundElements = element.boundElements.map((bound) => ({ ...bound, id: other(bound.id) }));
    if (element.type === "text" && element.containerId && ids.has(element.containerId)) changes.containerId = other(element.containerId);
    for (const end of ["startBinding", "endBinding"] as const) {
      const binding = (element as unknown as Record<string, Reference | null>)[end];
      if (binding && ids.has(binding.elementId)) changes[end] = { ...binding, elementId: other(binding.elementId) };
    }
    return Object.keys(changes).length ? ({ ...element, ...changes, version: element.version + 1 } as ExcalidrawElement) : element;
  });
}
