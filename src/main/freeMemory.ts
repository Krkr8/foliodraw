import type { WebContents } from "electron";

/**
 * Chromium's graphics process keeps up to 256 MB of pictures it no longer
 * needs, and has no setting for that. It lets go of them when memory is short,
 * so this says it is, and then takes that back: otherwise it would go on
 * saving memory, which makes scrolling slower, and not listen a second time.
 */
export async function freeMemory({ debugger: tools }: WebContents) {
  if (tools.isAttached()) return;
  try {
    tools.attach();
    try {
      await tools.sendCommand("Memory.setPressureNotificationsSuppressed", { suppressed: true });
      await tools.sendCommand("Memory.simulatePressureNotification", { level: "critical" });
    } finally {
      await tools.sendCommand("Memory.setPressureNotificationsSuppressed", { suppressed: false }).finally(() => tools.detach());
    }
  } catch {
    // The window is closing, or another Chromium doesn't know this. Nothing depends on it.
  }
}
