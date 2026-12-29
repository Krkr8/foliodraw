import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// One folder for all test data; tests/e2e/cleanup.ts deletes it at the end.
process.env.FOLIODRAW_TEST_TMP ??= mkdtempSync(join(tmpdir(), "foliodraw-test-"));

export default defineConfig({
  testDir: "tests/e2e",
  globalTeardown: "./tests/e2e/cleanup.ts",
  timeout: 30_000,
  // Every test starts its own app, so tests don't share anything.
  fullyParallel: true,
  workers: process.env.WORKERS ? Number(process.env.WORKERS) : 4,
  reporter: "list",
});
