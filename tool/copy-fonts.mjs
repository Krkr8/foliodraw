// Excalidraw's fonts ship with the app, so text works without internet.
import { cpSync, rmSync } from "node:fs";

const to = "src/renderer/public/fonts";
rmSync(to, { recursive: true, force: true });
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", to, { recursive: true });
cpSync("node_modules/@fontsource/playpen-sans-arabic/LICENSE", `${to}/PlaypenSansArabic-LICENSE.txt`);
