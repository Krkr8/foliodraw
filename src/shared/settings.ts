/** What the user can change in the settings dialog. */
export interface Settings {
  checkForUpdates: boolean;
  /** Holding a pen's side button turns it into the eraser. */
  sideButtonErases: boolean;
  /** One finger scrolls while the pen tool is active. */
  fingerScrolls: boolean;
  /** The eraser removes only what it touches of a stroke, not the whole stroke. */
  partialErase: boolean;
  /** Where the "Hold to erase" button is. */
  eraserSide: "left" | "right";
}

export const DEFAULT_SETTINGS: Settings = {
  checkForUpdates: true,
  sideButtonErases: true,
  fingerScrolls: true,
  partialErase: true,
  eraserSide: "right",
};
