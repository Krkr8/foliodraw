import { loadFromBlob } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

const TYPES = ["image/png", "image/svg+xml", "application/json", "application/vnd.excalidraw+json"];
const mayHoldDrawing = ({ type, name }: File) => TYPES.includes(type) || /\.(excalidraw|json)$/i.test(name);

/**
 * Excalidraw replaces everything with a drawing that's dropped on it. This
 * takes the drawing first, to add it to what's there. Anything else, such as a
 * picture without a drawing in it, goes on to Excalidraw.
 */
export function attachDrop(onDrawing: (elements: readonly ExcalidrawElement[], files: BinaryFiles, event: DragEvent) => void): () => void {
  let passing = false;
  const listener = (event: DragEvent) => {
    const target = event.target as Element | null;
    const file = event.dataTransfer?.files[0];
    if (passing || !target?.closest?.(".excalidraw") || !file || !mayHoldDrawing(file)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    loadFromBlob(file, null, null).then(
      ({ elements, files }) => onDrawing(elements, files, event),
      () => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        const { clientX, clientY } = event;
        passing = true;
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX, clientY, dataTransfer }));
        passing = false;
      },
    );
  };
  addEventListener("drop", listener, true);
  return () => removeEventListener("drop", listener, true);
}
