import type { LibraryItems } from "@excalidraw/excalidraw/types";

/** Excalidraw's shape library, the same one for every whiteboard on this device. */
export const loadLibrary = (): Promise<LibraryItems> => window.folio.library.get().catch(() => []) as Promise<LibraryItems>;

let last = "";

export async function saveLibrary(items: LibraryItems) {
  const text = JSON.stringify(items);
  if (text === last) return; // Excalidraw reports it with every whiteboard that's opened
  last = text;
  await window.folio.library.set(items as unknown[]).catch(() => (last = ""));
}
