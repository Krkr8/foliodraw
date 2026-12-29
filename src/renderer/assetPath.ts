// Has to run before Excalidraw loads: its fonts come from the app itself.
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH: string;
  }
}
window.EXCALIDRAW_ASSET_PATH = "/";
export {};
