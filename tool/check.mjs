// Everything that must pass before a merge: types and unit tests at the same
// time, then the build and the end-to-end tests.
import { spawn } from "node:child_process";

const npm = (...args) =>
  new Promise((resolve) => {
    const child = spawn("npm", ["run", "-s", ...args], { stdio: "inherit", shell: process.platform === "win32" });
    child.on("exit", (code) => resolve(code ?? 1));
  });

if ((await Promise.all([npm("typecheck"), npm("test")])).some((code) => code !== 0)) process.exit(1);
if ((await npm("build")) !== 0) process.exit(1);
process.exit(await npm("e2e"));
