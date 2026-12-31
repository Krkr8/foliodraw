import { PDFArray, PDFDict, PDFName, PDFRawStream, type PDFDocument, type PDFObject, type PDFRef } from "@cantoo/pdf-lib";
import { PdfFont, readStream, RIGHT_TO_LEFT, textOf, writeStream } from "./pdfFont";

/*
 * Chromium writes Arabic and Hebrew into a PDF as the standard describes it:
 * marked as reversed, each letter as a text of its own, and with another mark
 * wherever a glyph can mean several things. Most readers ignore the marks or
 * get lost in them, so many words weren't found, and in some readers none.
 *
 * What every reader understands: each word in one piece, letters in the order
 * they have on the page, and one meaning for each code. So a glyph with several
 * meanings gets several codes, and dots that are glyphs of their own are drawn
 * behind the words, where they don't cut a word in two. It looks the same.
 */

type FontOf = (name: string) => PdfFont | null;

/** Glyphs that are drawn together. */
interface Piece {
  font: PdfFont;
  /** What chooses the font and its size. */
  choice: string;
  size: number;
  x: number;
  y: number;
  codes: number[];
}

const CHOICE = /^\/(\S+) ([-\d.]+) Tf$/;
const MEANING = /^\/Span<<\/ActualText (?:<FEFF([0-9A-F]*)>|\(.*\)) >> BDC$/i;
const DRAWN = /^(?:([-\d.]+) ([-\d.]+) Td )?<([0-9A-F]+)> Tj$/i;
/** One of the two, in a whole drawing. */
const CHOICE_OR_CODES = /^\/(\S+) [-\d.]+ Tf$|<([0-9A-F]+)> Tj$/gim;
/** Letters, and the invisible signs that keep them apart or together. Brackets stay as they are: PDFium and Poppler read them in opposite ways. */
const MATTERS = new RegExp(`${RIGHT_TO_LEFT.source}|[\\u200c\\u200d]`);

/** Chromium marks only words of several glyphs as reversed. */
const isRightToLeft = (line: string) => line === "/ReversedChars BMC" || RIGHT_TO_LEFT.test(textOf(MEANING.exec(line)?.[1] ?? ""));
/**
 * Dots mean nothing, but PDFium (Chrome, Edge) would put a junk character in the
 * text for each. It skips what's marked as only a line break, and so do the others.
 */
const MEANS_NOTHING = "/Span<</ActualText <FEFF000A> >> BDC";
const short = (value: number) => String(+value.toFixed(5));

/** Only one of the glyphs gets the whole meaning: the widest, since dots and vowel marks are narrow. */
function giveMeaning(glyphs: Piece[], text: string): { letter: Piece; others: Piece[] } {
  const each = glyphs.flatMap((piece) => piece.codes.map((code, i) => ({ ...piece, x: piece.x + piece.font.widthOf(piece.codes.slice(0, i)) * piece.size, codes: [code] })));
  const width = ({ font, codes, size }: Piece) => font.widthOf(codes) * size;
  const letter = each.reduce((widest, piece) => (width(piece) > width(widest) ? piece : widest));
  for (const piece of each) piece.codes = [piece.font.codeFor(piece.codes[0]!, piece === letter ? text : "")];
  return { letter, others: each.filter((piece) => piece !== letter) };
}

/** Understands a block of text, or returns null if there's something in it that Chromium doesn't write. */
function read(lines: readonly string[], fontOf: FontOf): { matrix: string; words: Piece[]; dots: Piece[] } | null {
  const words: Piece[] = [];
  const dots: Piece[] = [];
  /** The open marks; for one with a meaning, the glyphs that have it. */
  const open: ({ text: string; glyphs: Piece[] } | null)[] = [];
  let matrix = "";
  let font: PdfFont | null = null;
  let [choice, size] = ["", 0];
  let [x, y, pen] = [0, 0, 0];
  for (const line of lines) {
    const mark = MEANING.exec(line);
    const chosen = CHOICE.exec(line);
    const drawn = DRAWN.exec(line);
    if (line === "/ReversedChars BMC") open.push(null);
    else if (mark) {
      if (open.at(-1)) return null;
      open.push({ text: textOf(mark[1] ?? ""), glyphs: [] });
    } else if (line === "EMC") {
      const meaning = open.pop();
      if (meaning === undefined) return null;
      if (!meaning?.glyphs.length) continue;
      if (MATTERS.test(meaning.text)) {
        const { letter, others } = giveMeaning(meaning.glyphs, meaning.text);
        words.push(letter);
        dots.push(...others);
      } else words.push(...meaning.glyphs);
    } else if (chosen) {
      font = fontOf(chosen[1]!);
      [choice, size] = [line, +chosen[2]!];
    } else if (!matrix && line.endsWith(" Tm")) matrix = line;
    else if (drawn && font && matrix) {
      if (drawn[1] !== undefined) [x, y, pen] = [x + +drawn[1], y + +drawn[2]!, x + +drawn[1]];
      const piece = { font, choice, size, x: pen, y, codes: font.codesOf(drawn[3]!) };
      pen += font.widthOf(piece.codes) * size;
      (open.at(-1)?.glyphs ?? words).push(piece);
    } else return null;
  }
  return open.length ? null : { matrix, words, dots };
}

/** Draws glyphs in the same font and at the same height as one text. */
function write(matrix: string, pieces: readonly Piece[], mark?: string): string[] {
  if (!pieces.length) return [];
  const lines = ["BT", ...(mark ? [mark] : []), matrix];
  let choice = "";
  let [x, y] = [0, 0];
  for (let i = 0; i < pieces.length; ) {
    const first = pieces[i]!;
    if (choice !== first.choice) lines.push((choice = first.choice));
    if (first.x !== x || first.y !== y) lines.push(`${short(first.x - x)} ${short(first.y - y)} Td`);
    [x, y] = [first.x, first.y];
    let pen = x;
    let text = "";
    for (; i < pieces.length && pieces[i]!.choice === choice && Math.abs(pieces[i]!.y - y) < 1e-4; i++) {
      const { font, size, codes, x: at } = pieces[i]!;
      const back = ((pen - at) / size) * 1000;
      const isApart = !!text && Math.abs(back) > 0.05;
      if (isApart) text += `> ${short(+back.toFixed(2))} <`;
      text += font.hexOf(codes);
      // Only what's written moves the reader's pen.
      pen = (isApart || !text ? at : pen) + font.widthOf(codes) * size;
    }
    lines.push(text.includes(">") ? `[<${text}>] TJ` : `<${text}> Tj`);
  }
  return [...lines, ...(mark ? ["EMC"] : []), "ET"];
}

function rewrite(content: string, fontOf: FontOf): string {
  const lines = content.split("\n");
  const written: string[] = [];
  let dots: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const end = lines[i] === "BT" ? lines.indexOf("ET", i) : -1;
    if (end < 0) {
      // The text ends here, and what follows may be somewhere else or have another color.
      written.push(...dots, lines[i]!);
      dots = [];
      continue;
    }
    const block = lines.slice(i + 1, end);
    const text = block.some(isRightToLeft) ? read(block, fontOf) : null;
    if (text) {
      written.push(...write(text.matrix, text.words));
      dots.push(...write(text.matrix, text.dots, MEANS_NOTHING));
    } else for (const line of lines.slice(i, end + 1)) written.push(line);
    i = end;
  }
  return [...written, ...dots].join("\n");
}

/** For a PDF that Chromium printed. */
export function makeSearchable({ context }: PDFDocument) {
  const name = (text: string) => PDFName.of(text);
  const fonts = new Map<PDFDict, PdfFont | null>();
  const fontsIn = (resources: PDFDict | undefined): FontOf => {
    const list = resources?.lookupMaybe(name("Font"), PDFDict);
    return (id) => {
      const dict = list?.lookupMaybe(name(id), PDFDict);
      if (!dict) return null;
      if (!fonts.has(dict)) fonts.set(dict, PdfFont.of(context, dict));
      return fonts.get(dict)!;
    };
  };

  /** What's in them is read again each time, since all of it together can be very large. */
  const drawings: { ref: PDFRef; stream: PDFRawStream; fontOf: FontOf }[] = [];
  const add = (ref: PDFObject | undefined, dict: PDFDict) => {
    const stream = context.lookup(ref);
    if (stream instanceof PDFRawStream) drawings.push({ ref: ref as PDFRef, stream, fontOf: fontsIn(dict.lookupMaybe(name("Resources"), PDFDict)) });
  };
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.get(name("Type")) === name("Page")) {
      const contents = object.lookup(name("Contents"));
      for (const part of contents instanceof PDFArray ? contents.asArray() : [object.get(name("Contents"))]) add(part, object);
    } else if (object instanceof PDFRawStream && object.dict.get(name("Subtype")) === name("Form")) add(ref, object.dict);
  }
  const withLetters: typeof drawings = [];
  for (const drawing of drawings) {
    const content = readStream(drawing.stream);
    if (/ReversedChars|ActualText/.test(content)) withLetters.push(drawing);
    let font: PdfFont | null = null;
    for (const [, id, codes] of content.matchAll(CHOICE_OR_CODES)) {
      if (id) font = drawing.fontOf(id);
      else font?.uses(font.codesOf(codes!));
    }
  }
  if (!withLetters.length) return;
  for (const { ref, stream, fontOf } of withLetters) {
    const content = readStream(stream);
    const written = rewrite(content, fontOf);
    if (written !== content) writeStream(context, ref, written);
  }
  for (const font of fonts.values()) font?.save();
}
