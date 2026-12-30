import { degrees, PDFDocument, rgb } from "@cantoo/pdf-lib";

export interface TestPage {
  /** In points; 72 are an inch. */
  size?: [number, number];
  turned?: number;
  /** The part that's shown: left, bottom, width, height. */
  crop?: [number, number, number, number];
  text?: string;
}

/** A PDF for tests. Each page says its number at the top left of what's printed. */
export async function makePdf(pages: TestPage[], { password, damaged }: { password?: string; damaged?: boolean } = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (const [i, { size, turned, crop, text = `Page ${i + 1}` }] of pages.entries()) {
    const [width, height] = size ?? [595, 842];
    const page = pdf.addPage([width, height]);
    page.drawText(text, { x: 50, y: height - 80, size: 24 });
    page.drawRectangle({ x: 50, y: height - 200, width: 100, height: 100, color: rgb(1, 0, 0) });
    if (turned) page.setRotation(degrees(turned));
    if (crop) page.setCropBox(...crop);
  }
  if (password) await pdf.encrypt({ userPassword: password, ownerPassword: password });
  if (!damaged) return pdf.save();
  // The first page doesn't say that it is one. PDF readers show it, and pdf-lib leaves it out.
  const file = Buffer.from(await pdf.save({ useObjectStreams: false })).toString("latin1");
  return new Uint8Array(Buffer.from(file.replace(/\/Type \/Page\b(?!s)/, "/Typo /Page"), "latin1"));
}

/** Japanese text in a font that isn't in the file, as many Asian PDFs have it. */
export function makeJapanesePdf(text: string): Uint8Array {
  const codes = [...text].map((letter) => letter.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const content = `BT /F1 60 Tf 60 600 Td <${codes}> Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 7 0 R >>",
    "<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 709 /Descent -241 /CapHeight 709 /StemV 69 >>",
  ];
  let file = "%PDF-1.4\n";
  const places = objects.map((object, i) => {
    const place = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return place;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, "0")} 00000 n \n`).join("")}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return new TextEncoder().encode(file);
}
