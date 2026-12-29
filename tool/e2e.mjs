// Runs the end-to-end tests against the built app.
import { runHidden } from "./hidden.mjs";

process.exit(runHidden(process.execPath, ["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)]));
