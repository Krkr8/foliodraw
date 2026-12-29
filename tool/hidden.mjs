// Runs a command on a hidden display on Linux (if mutter is installed), so
// test windows don't open on the desktop. HEADED=1 shows them.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter } from "node:path";

const has = (name) => process.env.PATH.split(delimiter).some((dir) => existsSync(`${dir}/${name}`));

/** Returns the command's exit code. */
export function runHidden(command, args) {
  const hidden =
    process.platform === "linux" && !process.env.HEADED && !process.env.FOLIODRAW_HIDDEN && has("mutter") && has("dbus-run-session");
  if (!hidden) return spawnSync(command, args, { stdio: "inherit" }).status ?? 1;
  const inner = ["sh", "-c", 'exec "$@" 2>&1', "sh", command, ...args];
  const mutter = ["mutter", "--headless", "--wayland", "--no-x11", "--virtual-monitor", "1600x1000", "--", ...inner];
  // The hidden desktop's own messages (stderr) are only noise.
  const env = { ...process.env, FOLIODRAW_HIDDEN: "1" };
  return spawnSync("dbus-run-session", ["--", ...mutter], { env, stdio: ["inherit", "inherit", "ignore"] }).status ?? 1;
}
