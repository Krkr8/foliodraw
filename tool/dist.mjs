// Builds the packages for this system into dist/. Tests also build other
// versions elsewhere, with FOLIODRAW_VERSION and FOLIODRAW_DIST.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

const version = process.env.FOLIODRAW_VERSION ?? JSON.parse(readFileSync("package.json", "utf8")).version;
const dist = process.env.FOLIODRAW_DIST ?? "dist";
const env = { ...process.env, FOLIODRAW_VERSION: version, FOLIODRAW_DIST: dist };
const run = (command, ...args) => {
  const { status } = spawnSync(command, args, { stdio: "inherit", env, shell: process.platform === "win32" });
  if (status !== 0) process.exit(status ?? 1);
};
rmSync(dist, { recursive: true, force: true });
if (!process.env.FOLIODRAW_SKIP_BUILD) run("npm", "run", "-s", "build");
run("node", "tool/notices.mjs");
run("npx", "electron-builder", process.platform === "win32" ? "--win" : "--linux", "--x64", "--publish", "never", `-c.extraMetadata.version=${version}`, `-c.directories.output=${dist}`);
if (process.platform === "linux") run("node", "tool/package-tar.mjs");
