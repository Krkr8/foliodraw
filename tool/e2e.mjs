// Runs the end-to-end tests against the built app:
//   npm run e2e [-- <filter and other Playwright options>]
import { execFileSync } from "node:child_process";
import { runHidden } from "./hidden.mjs";

// Electron downloads itself on first use. Do it once here, before several
// tests start at the same time; if it's already there, this does nothing.
execFileSync(process.execPath, ["node_modules/electron/install.js"], { stdio: "inherit" });

const run = (...args) => runHidden(process.execPath, ["node_modules/@playwright/test/cli.js", "test", "--pass-with-no-tests", ...process.argv.slice(2), ...args]);
// Tests that measure speed come afterwards, one at a time, so the others don't slow them down.
const results = [run("--grep-invert=@speed"), run("--grep=@speed", "--workers=1")];
process.exit(Math.max(...results));
