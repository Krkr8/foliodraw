import { Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export function Whiteboard() {
  const ready = (api: ExcalidrawImperativeAPI) => {
    if (window.folio.isTest) (window as unknown as { __excalidraw: ExcalidrawImperativeAPI }).__excalidraw = api;
  };
  // Shortcuts work right away, without clicking the canvas first.
  return <Excalidraw excalidrawAPI={ready} handleKeyboardGlobally autoFocus />;
}
