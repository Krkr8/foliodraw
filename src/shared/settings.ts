/** What the user can change in the settings dialog. */
export interface Settings {
  checkForUpdates: boolean;
  /** Holding a pen's side button turns it into the eraser. */
  sideButtonErases: boolean;
  /** One finger scrolls while the pen tool is active. */
  fingerScrolls: boolean;
  /** The eraser removes only what it touches of a stroke, not the whole stroke. */
  partialErase: boolean;
  /** The partial eraser's radius in screen pixels. */
  eraserSize: number;
  /** Where the "Hold to erase" button is. */
  eraserSide: "left" | "right";
}

export const ERASER_SIZES = { min: 4, max: 40 };

export const DEFAULT_SETTINGS: Settings = {
  checkForUpdates: true,
  sideButtonErases: true,
  fingerScrolls: true,
  partialErase: true,
  eraserSize: 10,
  eraserSide: "right",
};
