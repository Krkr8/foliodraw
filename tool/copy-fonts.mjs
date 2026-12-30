// Excalidraw's fonts and what pdf.js reads ship with the app, so text works without internet.
import { cpSync, rmSync } from "node:fs";

const to = "src/renderer/public/fonts";
rmSync(to, { recursive: true, force: true });
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", to, { recursive: true });
cpSync("node_modules/@fontsource/playpen-sans-arabic/LICENSE", `${to}/PlaypenSansArabic-LICENSE.txt`);

// What pdf.js needs for PDFs that don't bring everything themselves. Its script engine (QuickJS) stays out: PDFs run no scripts here.
const pdf = "src/renderer/public/pdf";
rmSync(pdf, { recursive: true, force: true });
for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  cpSync(`node_modules/pdfjs-dist/${folder}`, `${pdf}/${folder}`, { recursive: true, filter: (path) => !/quickjs/i.test(path) });
}
