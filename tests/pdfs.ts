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
export async function makePdf(pages: TestPage[], { password }: { password?: string } = {}): Promise<Uint8Array> {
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
  return pdf.save();
}
