// Builds the packages for this system into dist/.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

const run = (command, ...args) => {
  const { status } = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (status !== 0) process.exit(status ?? 1);
};
rmSync("dist", { recursive: true, force: true });
run("npm", "run", "-s", "build");
run("npx", "electron-builder", process.platform === "win32" ? "--win" : "--linux", "--x64", "--publish", "never");
if (process.platform === "linux") run("node", "tool/package-tar.mjs");
