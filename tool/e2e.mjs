// Runs the end-to-end tests against the built app.
import { execFileSync } from "node:child_process";
import { runHidden } from "./hidden.mjs";

// Electron downloads itself on first use. Do it once here, before several
// tests start at the same time; if it's already there, this does nothing.
execFileSync(process.execPath, ["node_modules/electron/install.js"], { stdio: "inherit" });

process.exit(runHidden(process.execPath, ["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)]));
