import { screen, type BrowserWindow, type Rectangle } from "electron";
import { readFileSync, writeFileSync } from "node:fs";

interface WindowState {
  bounds: Rectangle;
  maximized: boolean;
}

/** The last window size and place, if that place is still on a screen. */
export function loadWindowState(file: string): Partial<WindowState> {
  try {
    const { bounds, maximized } = JSON.parse(readFileSync(file, "utf8")) as WindowState;
    const area = screen.getDisplayMatching(bounds).workArea;
    const visible =
      bounds.x < area.x + area.width && bounds.x + bounds.width > area.x && bounds.y < area.y + area.height && bounds.y >= area.y - 10;
    return visible ? { bounds, maximized } : { bounds: { ...bounds, x: area.x, y: area.y }, maximized };
  } catch {
    return {};
  }
}

export function saveWindowState(file: string, window: BrowserWindow) {
  try {
    writeFileSync(file, JSON.stringify({ bounds: window.getNormalBounds(), maximized: window.isMaximized() }));
  } catch (error) {
    console.warn("Couldn't save the window size:", (error as NodeJS.ErrnoException).code);
  }
}
