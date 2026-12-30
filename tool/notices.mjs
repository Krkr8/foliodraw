// Part of tool/dist.mjs: lists everything in the app that others made, with its license.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOTS = ["@cantoo/pdf-lib", "@excalidraw/excalidraw", "@fontsource/playpen-sans-arabic", "fractional-indexing", "pdfjs-dist", "react", "react-dom"];
const FONTS = `Fonts that come with Excalidraw: Excalifont, Virgil, Nunito, Lilita One, Cascadia Code,
Liberation Sans and Xiaolai are under the SIL Open Font License 1.1, Comic Shanns is under
the MIT License. See https://github.com/excalidraw/excalidraw/tree/master/packages/excalidraw/fonts`;

/** The folder Node would load `name` from. */
function find(name, from) {
  for (let folder = from; ; folder = dirname(folder)) {
    const path = join(folder, "node_modules", name);
    if (existsSync(join(path, "package.json"))) return path;
    if (folder === dirname(folder)) return null;
  }
}

const seen = new Map();
const missing = [];
const visit = (name, from) => {
  const path = find(name, from);
  if (!path || seen.has(path)) return;
  const about = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  const file = readdirSync(path).find((entry) => /^(licen[sc]e|copying)(\.|-|$)/i.test(entry));
  const license = typeof about.license === "string" ? about.license : (about.license?.type ?? about.licenses?.map(({ type }) => type).join(", "));
  if (!license && !file) missing.push(name);
  seen.set(path, { name: `${name} ${about.version}`, license, text: file ? readFileSync(join(path, file), "utf8").trim() : "" });
  for (const dependency of Object.keys(about.dependencies ?? {})) visit(dependency, path);
};
for (const name of ROOTS) visit(name, resolve("."));

const parts = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
const line = "-".repeat(80);
writeFileSync(
  "out/THIRD-PARTY-NOTICES.txt",
  [`FolioDraw includes these works by others. Electron and Chromium have their own list in LICENSES.chromium.html.`, FONTS, ...parts.map(({ name, license, text }) => `${name}\nLicense: ${license ?? "see below"}${text ? `\n\n${text}` : ""}`)].join(`\n\n${line}\n\n`) + "\n",
);
console.log(`Notices for ${parts.length} packages${missing.length ? `; no license found for: ${missing.join(", ")}` : ""}`);
