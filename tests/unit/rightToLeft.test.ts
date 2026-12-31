import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "@cantoo/pdf-lib";
import { expect, it } from "vitest";
import { makeSearchable } from "../../src/main/rightToLeft";

const map = (...lines: string[]) => `/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${lines.join("\n")}\nendcmap\nend`;
const chars = (...lines: string[]) => map(`${lines.length} beginbfchar`, ...lines, "endbfchar");
const text = (stream: unknown) => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString("latin1");

/** A page as Chromium writes it, with one font. Every glyph is 500 wide, unless `widths` says something else. */
async function printed(content: string[], unicode: string, { widths = {}, type3 = false }: { widths?: Record<number, number>; type3?: boolean } = {}) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const page = pdf.addPage();
  const toUnicode = context.register(context.flateStream(unicode));
  const names = Array.from({ length: 6 }, (_, i) => `/g${i < 2 ? 0 : i}`);
  const font = type3
    ? context.obj({ Type: "Font", Subtype: "Type3", FontMatrix: [0.002, 0, 0, -0.002, 0, 0], FirstChar: 0, LastChar: 5, Widths: names.map((_, i) => widths[i] ?? 250), ToUnicode: toUnicode })
    : context.obj({ Type: "Font", Subtype: "Type0", ToUnicode: toUnicode, DescendantFonts: [{ Subtype: "CIDFontType2", CIDToGIDMap: "Identity", DW: 500, W: Object.entries(widths).flatMap(([glyph, width]) => [+glyph, [width]]) }] });
  if (type3) font.set(PDFName.of("Encoding"), context.obj({ Differences: [0, ...names.map((name) => PDFName.of(name.slice(1)))] }));
  page.node.set(PDFName.of("Resources"), context.obj({ Font: { F4: context.register(font) } }));
  page.node.set(PDFName.of("Contents"), context.register(context.flateStream(content.join("\n"))));
  makeSearchable(pdf);
  const again = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict).lookup(PDFName.of("F4"), PDFDict);
  const kid = type3 ? again : again.lookup(PDFName.of("DescendantFonts"), PDFArray).lookup(0, PDFDict);
  return { content: text(page.node.lookup(PDFName.of("Contents"))).split("\n"), unicode: text(again.lookup(PDFName.of("ToUnicode"))), font: again, kid, context };
}
const means = (hex: string) => `/Span<</ActualText <FEFF${hex}> >> BDC`;
const START = ["BT", "/ReversedChars BMC", "/F4 20 Tf", "1 0 0 -1 5 6 Tm"];

it("turns joined letters around, and uses plain letters instead of their shapes", async () => {
  const { unicode } = await printed([...START, "<0001> Tj", "EMC", "ET"], chars("<01A6> <FEFC>", "<01B4> <06440645>", "<0129> <0645>"));
  expect(unicode).toContain("<01A6> <06270644>"); // lam-alef, from left to right
  expect(unicode).toContain("<01B4> <06450644>");
  expect(unicode).toContain("<0129> <0645>");
  expect(unicode).toMatch(/begincodespacerange[\s\S]*endcodespacerange[\s\S]*endcmap/);
});

it("understands ranges", async () => {
  const { unicode } = await printed([...START, "<0001> Tj", "EMC", "ET"], map("2 beginbfrange", "<0010> <0012> <FE8D>", "<0020> <0021> [<0041> <FEFB>]", "endbfrange"));
  for (const line of ["<0010> <0627>", "<0011> <0627>", "<0012> <0628>", "<0020> <0041>", "<0021> <06270644>"]) expect(unicode).toContain(line);
});

it("makes lists of at most 100, as readers expect", async () => {
  const lines = Array.from({ length: 250 }, (_, i) => `<${(i + 1).toString(16).padStart(4, "0")}> <0645>`);
  const { unicode } = await printed([...START, "<0001> Tj", "EMC", "ET"], chars(...lines));
  expect([...unicode.matchAll(/(\d+) beginbfchar/g)].map(([, count]) => count)).toEqual(["100", "100", "50"]);
});

it("leaves everything without such letters exactly as it is", async () => {
  const latin = chars("<0001> <00660069>"); // the joined letters fi
  const content = ["BT", means("0066"), "/F4 20 Tf", "1 0 0 -1 5 6 Tm", "<0001> Tj", "EMC", "ET"];
  expect(await printed(content, latin)).toMatchObject({ content, unicode: latin });
});

it("writes a word as one piece, with every letter where it was", async () => {
  const lines = [...START, "<0001> Tj", means("0628"), "12 0 Td <0002> Tj", "EMC", "<0003> Tj", "EMC", "ET"];
  const { content } = await printed(lines, chars("<0001> <0645>", "<0002> <FE91>", "<0003> <0644>"));
  // The first letter is 10 wide and the second is 12 away. The third has no place of its own: it follows.
  expect(content).toEqual(["BT", "1 0 0 -1 5 6 Tm", "/F4 20 Tf", "[<0001> -100 <00020003>] TJ", "ET"]);
});

it("gives a glyph another number when it means something else", async () => {
  const lines = [...START, "<0001> Tj", means("06A9"), "10 0 Td <0002> Tj", "EMC", means("200C0645"), "10 0 Td <0001> Tj", "EMC", means("06A9"), "10 0 Td <0002> Tj", "EMC", "EMC", "ET"];
  const { content, unicode, kid } = await printed(lines, chars("<0001> <0645>", "<0002> <0643>"), { widths: { 2: 500, 7: 300 } });
  expect(content[3]).toBe("<0001000800090008> Tj");
  expect(unicode).toContain("<0002> <0643>");
  expect(unicode).toContain("<0008> <06A9>");
  expect(unicode).toContain("<0009> <0645200C>"); // from left to right, too
  const glyphs = Buffer.from(decodePDFRawStream(kid.lookup(PDFName.of("CIDToGIDMap")) as PDFRawStream).decode());
  expect([1, 2, 7, 8, 9].map((code) => glyphs.readUInt16BE(code * 2))).toEqual([1, 2, 7, 2, 1]);
  expect(kid.lookup(PDFName.of("W"))!.toString().replace(/\s+/g, " ")).toBe("[ 2 [ 500 ] 7 [ 300 ] 8 [ 500 ] 9 [ 500 ] ]");
});

it("puts dots behind the words, and only the letter means something", async () => {
  const lines = [...START, means("0646"), "3 -4 Td <0002> Tj", "-3 4 Td <0001> Tj", "EMC", "10 0 Td <0003> Tj", "EMC", "ET", "BT", "/F4 20 Tf", "1 0 0 -1 5 6 Tm", "20 0 Td <0004> Tj", "ET", "Q"];
  const { content, unicode } = await printed(lines, chars("<0001> <0000>", "<0002> <FBB2>", "<0003> <0645>", "<0004> <0020>"), { widths: { 2: 0 } });
  expect(content).toEqual(["BT", "1 0 0 -1 5 6 Tm", "/F4 20 Tf", "<00060003> Tj", "ET", ...lines.slice(-6, -1), "BT", means("000A"), "1 0 0 -1 5 6 Tm", "/F4 20 Tf", "3 -4 Td", "<0005> Tj", "EMC", "ET", "Q"]);
  expect(unicode).toContain("<0006> <0646>");
  expect(unicode).toContain("<0005> <200B>");
});

it("keeps new numbers in a font that has no such letters itself", async () => {
  // A sign that keeps letters apart, from another font than the letters.
  const lines = [...START, means("200C"), "<0002> Tj", "EMC", "EMC", "ET"];
  const { content, unicode, kid } = await printed(lines, chars("<0002> <0020>"));
  expect(content[3]).toBe("<0003> Tj");
  expect(unicode).toContain("<0003> <200C>");
  expect(Buffer.from(decodePDFRawStream(kid.lookup(PDFName.of("CIDToGIDMap")) as PDFRawStream).decode()).readUInt16BE(6)).toBe(2);
});

it("finds free numbers in fonts that have only 256", async () => {
  const lines = [...START, means("06A9"), "<02> Tj", "EMC", "<03> Tj", "EMC", "ET"];
  const { content, unicode, font } = await printed(lines, chars("<02> <0643>", "<03> <0645>"), { type3: true, widths: { 2: 125 } });
  expect(content[3]).toBe("<0103> Tj");
  expect(unicode).toContain("<01> <06A9>");
  expect(font.lookup(PDFName.of("Encoding"), PDFDict).get(PDFName.of("Differences"))!.toString()).toBe("[ 0 /g0 /g2 /g2 /g3 /g4 /g5 ]");
  expect(font.get(PDFName.of("Widths"))!.toString()).toBe("[ 250 125 125 250 250 250 ]");
});

it("handles words of a single glyph, which Chromium doesn't mark as reversed", async () => {
  const { content, unicode } = await printed(["BT", means("06440627"), "/F4 20 Tf", "1 0 0 -1 5 6 Tm", "<0001> Tj", "EMC", "ET"], chars("<0001> <0644>"));
  expect(content).toEqual(["BT", "1 0 0 -1 5 6 Tm", "/F4 20 Tf", "<0002> Tj", "ET"]);
  expect(unicode).toContain("<0002> <06270644>");
});

it("leaves text alone that's drawn in a way it doesn't know", async () => {
  const lines = [...START, "2 Tr", means("06A9"), "<0002> Tj", "EMC", "EMC", "ET"];
  expect((await printed(lines, chars("<0002> <0643>"))).content).toEqual(lines);
});
