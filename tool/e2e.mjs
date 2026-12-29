// Runs the end-to-end tests against the built app. On Linux with mutter they
// run on a hidden display, so no windows open on the desktop (HEADED=1 shows them).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter } from "node:path";

// Electron downloads itself on first use. Do it once here, before several
// tests start at the same time; if it's already there, this does nothing.
execFileSync(process.execPath, ["node_modules/electron/install.js"], { stdio: "inherit" });

const args = ["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)];
const has = (name) => process.env.PATH.split(delimiter).some((dir) => existsSync(`${dir}/${name}`));
const hidden = process.platform === "linux" && !process.env.HEADED && has("mutter") && has("dbus-run-session");
const [command, rest] = hidden
  ? ["dbus-run-session", ["--", "mutter", "--headless", "--wayland", "--no-x11", "--virtual-monitor", "1600x1000", "--", "sh", "-c", 'exec "$@" 2>&1', "sh", process.execPath, ...args]]
  : [process.execPath, args];
// The hidden desktop's own messages (stderr) are only noise; the tests write to stdout.
process.exit(spawnSync(command, rest, { stdio: ["inherit", "inherit", hidden ? "ignore" : "inherit"] }).status ?? 1);
