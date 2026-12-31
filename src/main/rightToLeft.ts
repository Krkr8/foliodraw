import { decodePDFRawStream, PDFDict, PDFName, PDFRawStream, type PDFDocument } from "@cantoo/pdf-lib";

/*
 * Chromium writes Arabic and Hebrew into a PDF as the standard describes it:
 * marked as reversed, and with the text of joined letters in reading order.
 * Most readers ignore the marks and turn right-to-left text around letter by
 * letter, so searching for a word with لا or لم found nothing, and in some
 * readers no Arabic word at all. What every reader understands is text as it
 * lies on the page, from left to right.
 */

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const MOST_LINES = 100;

const textOf = (hex: string) => (hex.match(/.{4}/g) ?? []).map((unit) => String.fromCharCode(parseInt(unit, 16))).join("");
const hexOf = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")).join("");
/** Plain letters instead of their joined shapes, from left to right. */
const visual = (text: string) => (RIGHT_TO_LEFT.test(text) ? [...text.normalize("NFKC")].reverse().join("") : text);

/** A font's list of what its glyphs mean, a `ToUnicode` map, with right-to-left letters as they lie on the page. */
export function withVisualOrder(map: string): string {
  const texts = new Map<number, string>();
  for (const [, lines] of map.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, glyph, text] of lines!.matchAll(/<([0-9A-F]+)>\s*<([0-9A-F]+)>/gi)) texts.set(parseInt(glyph!, 16), textOf(text!));
  for (const [, lines] of map.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const [, from, to, start, list] of lines!.matchAll(/<([0-9A-F]+)>\s*<([0-9A-F]+)>\s*(?:<([0-9A-F]+)>|\[([^\]]*)\])/gi)) {
      const first = parseInt(from!, 16);
      const each = list?.match(/[0-9A-F]+/gi);
      for (let glyph = first; glyph <= parseInt(to!, 16); glyph++) {
        const text = each ? textOf(each[glyph - first] ?? "") : textOf(start!);
        texts.set(glyph, each ? text : text.slice(0, -1) + String.fromCharCode(text.charCodeAt(text.length - 1) + glyph - first));
      }
    }
  if (![...texts.values()].some((text) => RIGHT_TO_LEFT.test(text))) return map;

  const lines = [...texts].map(([glyph, text]) => `<${glyph.toString(16).toUpperCase().padStart(4, "0")}> <${hexOf(visual(text))}>`);
  const lists: string[] = [];
  for (let i = 0; i < lines.length; i += MOST_LINES) {
    const some = lines.slice(i, i + MOST_LINES);
    lists.push(`${some.length} beginbfchar\n${some.join("\n")}\nendbfchar\n`);
  }
  const rest = map.replace(/\d+\s+beginbf(char|range)[\s\S]*?endbf\1\s*/g, "");
  return rest.replace("endcmap", () => `${lists.join("")}endcmap`);
}

/** A letter with vowel marks has a glyph for each of them, and only the text around them all says how they belong together. */
function isOneGlyph(lines: readonly string[], start: number): boolean {
  if (!lines[start]!.startsWith("/Span<</ActualText")) return false;
  return lines.slice(start, lines.indexOf("EMC", start)).filter((line) => line.endsWith(" Tj")).length === 1;
}

/** What a page draws, without the marks around reversed text. */
export function withoutMarks(content: string): string {
  /** For each mark that's open, whether it's one that goes. */
  const open: boolean[] = [];
  const lines = content.split("\n");
  return lines
    .filter((line, i) => {
      if (/\bB(MC|DC)$/.test(line)) {
        const goes = line === "/ReversedChars BMC" || (open.includes(true) && isOneGlyph(lines, i));
        open.push(goes);
        return !goes;
      }
      return line === "EMC" ? !open.pop() : true;
    })
    .join("\n");
}

/** For a PDF that Chromium printed. */
export function makeSearchable({ context }: PDFDocument) {
  const objects = context.enumerateIndirectObjects();
  const change = (ref: (typeof objects)[number][0], stream: PDFRawStream, how: (text: string) => string) => {
    const before = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    const after = how(before);
    if (after === before) return;
    const changed = context.flateStream(Buffer.from(after, "latin1"));
    for (const [key, value] of stream.dict.entries()) if (!["Length", "Filter", "DecodeParms"].includes(key.decodeText())) changed.dict.set(key, value);
    context.assign(ref, changed);
  };
  const maps = new Set(objects.flatMap(([, object]) => (object instanceof PDFDict ? [object.get(PDFName.of("ToUnicode"))] : [])));
  for (const [ref, object] of objects) {
    if (!(object instanceof PDFRawStream)) continue;
    if (maps.has(ref)) change(ref, object, withVisualOrder);
    // What pages draw has no type, and what's drawn as a part of them is a form.
    else if (!object.dict.has(PDFName.of("Subtype")) || object.dict.get(PDFName.of("Subtype")) === PDFName.of("Form")) change(ref, object, (text) => (text.includes("/ReversedChars BMC") ? withoutMarks(text) : text));
  }
}
