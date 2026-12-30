import { defineConfig } from "vitest/config";

// As in src/main/index.ts.
process.env.UV_THREADPOOL_SIZE ??= "32";

export default defineConfig({
  // `npm run check` runs these while types and the build use the computer too, which can make a test take several times longer.
  test: { include: ["tests/unit/**/*.test.ts"], passWithNoTests: true, testTimeout: 20_000 },
});
