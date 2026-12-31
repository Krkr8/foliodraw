import { deflateSync, inflateSync } from "node:zlib";
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, type PDFContext, type PDFRef } from "@cantoo/pdf-lib";

export const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const MOST_LINES = 100;
const name = (text: string) => PDFName.of(text);

const isPacked = ({ dict }: PDFRawStream) => dict.get(name("Filter")) === name("FlateDecode") && !dict.has(name("DecodeParms"));
/** Node is several times faster at this than the library. */
const unpack = (stream: PDFRawStream) => (isPacked(stream) ? inflateSync(stream.getContents()) : Buffer.from(decodePDFRawStream(stream).decode()));
export const readStream = (stream: PDFRawStream) => unpack(stream).toString("latin1");
/** Twice as fast as the usual level, for files that are 5% larger. */
const PACKING = { level: 4 };
export function writeStream(context: PDFContext, ref: PDFRef, text: string) {
  const written = context.stream(deflateSync(Buffer.from(text, "latin1"), PACKING), { Filter: "FlateDecode" });
  for (const [key, value] of (context.lookup(ref) as PDFRawStream).dict.entries()) if (!["Length", "Filter", "DecodeParms"].includes(key.decodeText())) written.dict.set(key, value);
  context.assign(ref, written);
}

export const textOf = (hex: string) => (hex.match(/.{4}/g) ?? []).map((unit) => String.fromCharCode(parseInt(unit, 16))).join("");
const hexOf = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0");
/** Plain letters instead of their joined shapes, from left to right. Signs that stand for whole words, like ﷺ, stay signs. */
const visual = (text: string) => (RIGHT_TO_LEFT.test(text) ? [...text.replace(/[^\ufdf0-\ufdff]+/g, (part) => part.normalize("NFKC"))].reverse().join("") : text);

/** What the glyphs mean, from a font's `ToUnicode` map. */
function readMeanings(map: string): Map<number, string> {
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
  // Chromium writes a zero for glyphs that mean nothing.
  for (const [glyph, text] of texts) texts.set(glyph, text.replaceAll("\0", ""));
  return texts;
}

/** The numbers in a width list, `[first [width width …] first last width …]`. */
function readWidths(list: PDFArray | undefined): Map<number, number> {
  const widths = new Map<number, number>();
  const number = (i: number) => list!.lookup(i, PDFNumber).asNumber();
  for (let i = 0; list && i < list.size(); ) {
    const first = number(i);
    const next = list.lookup(i + 1);
    if (next instanceof PDFArray) {
      for (let k = 0; k < next.size(); k++) widths.set(first + k, next.lookup(k, PDFNumber).asNumber());
      i += 2;
    } else {
      for (let code = first; code <= number(i + 1); code++) widths.set(code, number(i + 2));
      i += 3;
    }
  }
  return widths;
}

/**
 * A font of a PDF that Chromium printed. It's one of two kinds: a TrueType
 * font, where a code has 16 bits and is the glyph's number, or one with a
 * drawing for each glyph, where a code has 8.
 */
export class PdfFont {
  /** How many hex digits a code has. */
  readonly digits: 2 | 4;
  private readonly map: string;
  private readonly meanings: Map<number, string>;
  private readonly widths: Map<number, number>;
  private readonly usualWidth: number;
  /** How much one unit of a width is, when the font has size 1. */
  private readonly unit: number;
  private readonly used = new Set<number>([0]);
  /** Codes that were added, by glyph and meaning. */
  private readonly added = new Map<string, { code: number; glyph: number }>();

  private constructor(
    private readonly context: PDFContext,
    private readonly dict: PDFDict,
    /** What a TrueType font says about its glyphs; null for the other kind. */
    private readonly glyphs: PDFDict | null,
  ) {
    this.digits = glyphs ? 4 : 2;
    this.map = readStream(dict.lookup(name("ToUnicode")) as PDFRawStream);
    this.meanings = readMeanings(this.map);
    if (glyphs) {
      this.widths = readWidths(glyphs.lookupMaybe(name("W"), PDFArray));
      this.usualWidth = glyphs.lookupMaybe(name("DW"), PDFNumber)?.asNumber() ?? 1000;
      this.unit = 1 / 1000;
    } else {
      const first = dict.lookup(name("FirstChar"), PDFNumber).asNumber();
      const list = dict.lookup(name("Widths"), PDFArray);
      this.widths = new Map(Array.from({ length: list.size() }, (_, i) => [first + i, list.lookup(i, PDFNumber).asNumber()]));
      this.usualWidth = 0;
      this.unit = dict.lookup(name("FontMatrix"), PDFArray).lookup(0, PDFNumber).asNumber();
    }
  }

  /** Null for a font that's made in another way, or doesn't say what its glyphs mean. */
  static of(context: PDFContext, dict: PDFDict): PdfFont | null {
    if (!(context.lookup(dict.get(name("ToUnicode"))) instanceof PDFRawStream)) return null;
    const kind = dict.get(name("Subtype"));
    if (kind === name("Type3")) return dict.lookupMaybe(name("FirstChar"), PDFNumber)?.asNumber() === 0 ? new PdfFont(context, dict, null) : null;
    const glyphs = kind === name("Type0") ? dict.lookupMaybe(name("DescendantFonts"), PDFArray)?.lookupMaybe(0, PDFDict) : undefined;
    const isKnown = glyphs?.get(name("Subtype")) === name("CIDFontType2") && glyphs.get(name("CIDToGIDMap")) === name("Identity");
    return isKnown ? new PdfFont(context, dict, glyphs) : null;
  }

  codesOf = (hex: string) => (hex.match(new RegExp(`.{${this.digits}}`, "g")) ?? []).map((code) => parseInt(code, 16));
  hexOf = (codes: readonly number[]) => codes.map((code) => hexOf(code, this.digits)).join("");
  /** How wide these glyphs are together, in a font of size 1. */
  widthOf = (codes: readonly number[]) => codes.reduce((sum, code) => sum + (this.widths.get(code) ?? this.usualWidth), 0) * this.unit;

  /** Codes that text already has. Needed before the first `codeFor`. */
  uses(codes: readonly number[]) {
    for (const code of codes) this.used.add(code);
  }

  /** A code for the same glyph that means `text`. */
  codeFor(glyph: number, text: string): number {
    const meaning = visual(text);
    const known = this.meanings.get(glyph);
    if (known !== undefined && visual(known) === meaning) return glyph;
    const key = `${glyph} ${meaning}`;
    const code = this.added.get(key)?.code ?? this.freeCode();
    if (code === null) return glyph;
    this.added.set(key, { code, glyph });
    this.used.add(code);
    this.meanings.set(code, text);
    this.widths.set(code, this.widths.get(glyph) ?? this.usualWidth);
    return code;
  }

  private freeCode(): number | null {
    if (this.glyphs) {
      const code = Math.max(...this.used, ...this.meanings.keys(), ...this.widths.keys()) + 1;
      return code <= 0xffff ? code : null;
    }
    const drawings = this.drawings();
    for (let code = 1; code <= 0xff; code++) {
      // Codes without a glyph show the same drawing as the first one.
      const isEmpty = code + 1 >= drawings.size() || drawings.get(code + 1) === drawings.get(1);
      if (isEmpty && !this.used.has(code) && !this.meanings.has(code)) return code;
    }
    return null;
  }

  /** The names of the drawings, after a zero for the first code. */
  private drawings = () => this.dict.lookup(name("Encoding"), PDFDict).lookup(name("Differences"), PDFArray);

  /** Writes the meanings from left to right, and the codes that were added. */
  save() {
    if (!this.added.size && ![...this.meanings.values()].some((text) => RIGHT_TO_LEFT.test(text))) return;
    const lines = [...this.meanings].map(([code, text]) => {
      const meaning = visual(text) || "\u200b";
      return `<${hexOf(code, this.digits)}> <${Array.from({ length: meaning.length }, (_, i) => hexOf(meaning.charCodeAt(i), 4)).join("")}>`;
    });
    const lists: string[] = [];
    for (let i = 0; i < lines.length; i += MOST_LINES) {
      const some = lines.slice(i, i + MOST_LINES);
      lists.push(`${some.length} beginbfchar\n${some.join("\n")}\nendbfchar\n`);
    }
    const rest = this.map.replace(/\d+\s+beginbf(char|range)[\s\S]*?endbf\1\s*/g, "");
    writeStream(
      this.context,
      this.dict.get(name("ToUnicode")) as PDFRef,
      rest.replace("endcmap", () => `${lists.join("")}endcmap`),
    );
    if (!this.added.size) return;
    const added = [...this.added.values()];
    const last = Math.max(...added.map(({ code }) => code));
    if (this.glyphs) this.saveNumbers(this.glyphs, added, last);
    else this.saveDrawings(added, last);
  }

  private saveNumbers(glyphs: PDFDict, added: { code: number; glyph: number }[], last: number) {
    const numbers = Buffer.alloc((last + 1) * 2);
    for (let code = 0; code <= last; code++) numbers.writeUInt16BE(code, code * 2);
    const widths = glyphs.lookupMaybe(name("W"), PDFArray) ?? this.context.obj([]);
    glyphs.set(name("W"), widths);
    for (const { code, glyph } of added) {
      numbers.writeUInt16BE(glyph, code * 2);
      widths.push(PDFNumber.of(code));
      widths.push(this.context.obj([this.widths.get(code)!]));
    }
    glyphs.set(name("CIDToGIDMap"), this.context.register(this.context.flateStream(numbers)));
  }

  private saveDrawings(added: { code: number; glyph: number }[], last: number) {
    const widths = this.dict.lookup(name("Widths"), PDFArray);
    const drawings = this.drawings();
    while (widths.size() <= last) widths.push(PDFNumber.of(0));
    while (drawings.size() <= last + 1) drawings.push(drawings.get(1));
    for (const { code, glyph } of added) {
      widths.set(code, PDFNumber.of(this.widths.get(code)!));
      drawings.set(code + 1, drawings.get(glyph + 1));
    }
    this.dict.set(name("LastChar"), PDFNumber.of(widths.size() - 1));
  }
}
