// Everything that must pass before a merge: types, unit tests and the build at
// the same time, then the end-to-end tests. On Linux, sync is also tested in a
// folder that takes no notice of capitals, as on Windows, if the system can do that.
import { spawn, spawnSync } from "node:child_process";

const run = (command, ...args) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32" });
    child.on("exit", (code) => resolve(code ?? 1));
  });
const npm = (...args) => run("npm", "run", "-s", ...args);
const likeWindows = async () => {
  if (process.platform !== "linux") return 0;
  if (spawnSync("tool/like-windows.sh", ["true"]).status === 0) return run("tool/like-windows.sh", "npx", "vitest", "run", "tests/unit/sync");
  console.log("Not tested without capitals: this system has no such folders.");
  return 0;
};

if ((await Promise.all([npm("typecheck"), npm("test"), npm("build"), likeWindows()])).some((code) => code !== 0)) process.exit(1);
process.exit(await npm("e2e"));
