import { app, dialog, ipcMain, type BrowserWindow } from "electron";

const WAIT_MS = 5000;

/** Lets the interface save before its window closes, and asks if that doesn't work. `onKeptOpen` runs if the user stays. */
export function guardClose(window: BrowserWindow, onKeptOpen: () => void) {
  let mayClose = false;
  let asking = false;
  let quitting = false;
  const willQuit = () => (quitting = true);
  app.on("before-quit", willQuit);

  const saved = () =>
    new Promise<boolean>((done) => {
      const answer = (_event: unknown, ok: boolean) => finish(ok);
      const timer = setTimeout(() => finish(false), WAIT_MS);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        ipcMain.off("window:saved", answer);
        done(ok);
      };
      ipcMain.on("window:saved", answer);
      window.webContents.send("window:before-close");
    });

  window.on("close", async (event) => {
    if (mayClose || window.webContents.isCrashed()) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    if (!(await saved())) {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        message: "FolioDraw couldn't save your last changes.",
        detail: "Check that the vault's folder is there and the disk isn't full.",
        buttons: ["Keep open", "Close without saving"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 0) {
        asking = false;
        quitting = false;
        onKeptOpen();
        return;
      }
    }
    mayClose = true;
    window.close();
    if (quitting) app.quit();
  });
  window.on("closed", () => app.off("before-quit", willQuit));
}
