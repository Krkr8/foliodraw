import { app, net, shell } from "electron";
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallKind, UpdateStatus } from "../../shared/update";
import { downloadTo, installAppImage, installTar } from "./installers";
import { linuxKind } from "./kind";
import { UPDATE_KEY } from "./key";
import { findUpdate, type Fetch, type Update } from "./release";
import { UpdateRejected, verifyFile, verifySums } from "./verify";

/** Where the Windows installer is downloaded to. It's still running when the new version starts, so that deletes it later. */
const downloadFolder = () => join(app.getPath("temp"), "foliodraw-update");

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** After a check that failed, for example because the computer wasn't online yet. */
const CHECK_AGAIN_MS = 15 * 60 * 1000;

// Through Chromium, so the system's proxy settings apply.
const fetch: Fetch = (url, init) => net.fetch(url, init);

const writable = (path: string) => {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export function installKind(): InstallKind {
  if (!app.isPackaged) return "manual";
  if (process.platform === "win32") return existsSync(join(dirname(process.execPath), "Uninstall FolioDraw.exe")) ? "windows" : "manual";
  let installKind: string | null = null;
  try {
    installKind = readFileSync(join(process.resourcesPath, "install-kind"), "utf8").trim();
  } catch {
    // Not from the tar.gz.
  }
  return linuxKind({ execPath: process.execPath, env: process.env, installKind, writable });
}

/** Starts `executable` once this process has ended. */
function startAfterExit(executable: string) {
  const env = { ...process.env };
  // These point into the old AppImage, which is gone by then.
  for (const name of ["APPIMAGE", "APPDIR", "ARGV0", "OWD", "LD_LIBRARY_PATH"]) delete env[name];
  const wait = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done; exec "$0" >/dev/null 2>&1`;
  spawn("/bin/sh", ["-c", wait, executable], { detached: true, stdio: "ignore", cwd: homedir(), env }).unref();
}

export class Updater {
  private status: UpdateStatus = { state: "none", kind: installKind() };
  private update: Update | null = null;
  private forgetRestart = () => {};

  constructor(
    private readonly enabled: () => boolean,
    private readonly changed: (status: UpdateStatus) => void,
  ) {}

  /** Checks a little after the start, then daily, and sooner if a check failed. */
  start() {
    const testing = process.env.FOLIODRAW_UPDATE_URL;
    if (!app.isPackaged && !testing) return;
    const clean = () => rm(downloadFolder(), { recursive: true, force: true }).catch(() => {});
    let again: NodeJS.Timeout | undefined;
    const check = () => {
      clearTimeout(again);
      if (!this.enabled()) return;
      this.check().catch((error) => {
        console.warn("Update check failed:", error.message);
        clearTimeout(again);
        again = setTimeout(check, testing ? 200 : CHECK_AGAIN_MS);
      });
    };
    setTimeout(() => void clean().then(check), testing ? 0 : FIRST_CHECK_MS);
    setInterval(check, CHECK_EVERY_MS);
  }

  get(): UpdateStatus {
    return this.status;
  }

  async check(): Promise<UpdateStatus> {
    if (this.status.state === "downloading" || this.status.state === "restarting") return this.status;
    this.update = await findUpdate(app.getVersion(), this.status.kind, process.env.FOLIODRAW_UPDATE_URL || undefined, fetch);
    const { update } = this;
    this.set(update ? { state: "available", version: update.version, notes: update.notes } : { state: "none" });
    return this.status;
  }

  /** Downloads, checks and installs the update, then restarts into it. */
  async install(): Promise<void> {
    const { update } = this;
    const { kind } = this.status;
    if (!update || this.status.state === "downloading" || this.status.state === "restarting") return;
    if (kind === "manual") {
      await shell.openExternal(update.pageUrl);
      return;
    }
    const about = { version: update.version, notes: update.notes };
    const appImage = process.env.APPIMAGE ?? "";
    const installDir = dirname(process.execPath);
    // Next to what it replaces, so the final swap stays on one disk.
    const file = {
      windows: join(downloadFolder(), update.fileName),
      appimage: join(dirname(appImage), ".foliodraw-update.AppImage"),
      tar: `${installDir}.update.tar.gz`,
    }[kind];
    try {
      this.set({ state: "downloading", progress: 0, ...about });
      const [sums, sig] = await Promise.all([update.sumsUrl, update.sigUrl].map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`The download got ${response.status}`);
        return Buffer.from(await response.arrayBuffer());
      }));
      const sum = verifySums(sums!, sig!, UPDATE_KEY).get(update.fileName);
      if (!sum) throw new UpdateRejected("The release's list doesn't have this file");
      if (kind === "windows") await mkdir(downloadFolder(), { recursive: true });
      let shown = 0;
      await downloadTo(update.fileUrl, file, (progress) => {
        if (progress - shown < 0.01 && progress < 1) return;
        shown = progress;
        this.set({ state: "downloading", progress, ...about });
      }, fetch);
      await verifyFile(file, sum);
      if (kind === "tar") {
        await installTar(file, installDir);
        await rm(file, { force: true });
      }
      if (kind === "appimage") await installAppImage(file, appImage);
      this.set({ state: "restarting", ...about });
      // Only once the app has really quit: work may still need saving.
      const restart = () => {
        if (kind === "windows") spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
        else startAfterExit(kind === "appimage" ? appImage : join(installDir, "foliodraw.sh"));
      };
      app.once("quit", restart);
      this.forgetRestart = () => app.off("quit", restart);
      app.quit();
    } catch (error) {
      await rm(file, { force: true }).catch(() => {});
      console.warn("Update failed:", (error as Error).name);
      const reason = error instanceof UpdateRejected ? "The download didn't pass the safety check." : "The download or installation didn't work.";
      this.set({ state: "failed", error: `${reason} Nothing was changed.`, ...about });
    }
  }

  /** The user kept the window open because something couldn't be saved: offers the update again, for later. */
  keptOpen() {
    if (this.status.state !== "restarting") return;
    this.forgetRestart();
    const { version, notes } = this.status;
    this.set({ state: "available", ...(version !== undefined && { version }), ...(notes !== undefined && { notes }) });
  }

  private set(status: Omit<UpdateStatus, "kind">) {
    this.status = { ...status, kind: this.status.kind };
    this.changed(this.status);
  }
}
