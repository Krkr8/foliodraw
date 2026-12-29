import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import "./fonts.css";

const RANGE = "U+600-6FF, U+750-77F, U+FB50-FDFF, U+FE70-FEFF";
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/;
/** Excalidraw's numbers for the fonts that `fonts.css` adds Arabic to. */
const FAMILIES: Record<number, string> = { 1: "Virgil", 5: "Excalifont" };

/** Excalidraw measures a text once, so the font has to be there before the first letter. */
export const loadArabicFont = () => Promise.all(Object.values(FAMILIES).map((family) => document.fonts.load(`20px ${family}`, "م")));

/** Style rules with the font inside, for an SVG with these shapes; empty if they have no Arabic. */
export async function arabicFontRules(elements: readonly ExcalidrawElement[]): Promise<string> {
  const families = new Set(elements.flatMap((element) => (element.type === "text" && ARABIC.test(element.text) ? (FAMILIES[element.fontFamily] ?? []) : [])));
  if (!families.size) return "";
  const { default: data } = await import("@fontsource/playpen-sans-arabic/files/playpen-sans-arabic-arabic-400-normal.woff2?inline");
  return [...families].map((family) => `@font-face { font-family: ${family}; src: url(${data}); unicode-range: ${RANGE}; }`).join("\n");
}
