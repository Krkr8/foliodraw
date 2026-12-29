import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: { define: { __FOLIODRAW_UPDATE_KEY__: JSON.stringify(process.env.FOLIODRAW_UPDATE_KEY ?? "") } },
  // A sandboxed preload script has to be CommonJS.
  preload: { build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: { plugins: [react()], build: { target: "chrome140" } },
});
