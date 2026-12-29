import { Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { chooseTheme, currentTheme } from "../theme";

export function Whiteboard() {
  const ready = (api: ExcalidrawImperativeAPI) => {
    if (window.folio.isTest) (window as unknown as { __excalidraw: ExcalidrawImperativeAPI }).__excalidraw = api;
  };
  return (
    <Excalidraw
      excalidrawAPI={ready}
      initialData={{ appState: { theme: currentTheme() } }}
      onChange={(_elements, appState) => chooseTheme(appState.theme)}
      // Shortcuts work right away, without clicking the canvas first.
      handleKeyboardGlobally
      autoFocus
    />
  );
}
