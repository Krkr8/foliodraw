import { defineConfig } from "vitest/config";

export default defineConfig({
  // `npm run check` runs these while types and the build use the computer too, which can make a test take several times longer.
  test: { include: ["tests/unit/**/*.test.ts"], passWithNoTests: true, testTimeout: 20_000 },
});
