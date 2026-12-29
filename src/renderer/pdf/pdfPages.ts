import type { PdfPlace } from "../../shared/types";
import type { Region } from "./pageImages";
import { openPdf, UnusablePdf, type PdfFile, type PdfSource } from "./pdfFile";

const FIRST_PART = 64 * 1024;

/** Reads a document's PDF from the vault. The path is asked for every time, since a document can be renamed while it's open. */
async function stored(docPath: () => string, fileId: string): Promise<PdfSource> {
  const { vault } = window.folio;
  const { bytes, size } = await vault.readAssetPart(docPath(), fileId, 0, FIRST_PART);
  return {
    size,
    async read(from, to) {
      if (to <= bytes.length) return bytes.slice(from, to);
      return (await vault.readAssetPart(docPath(), fileId, from, to)).bytes;
    },
  };
}

export interface PdfPages {
  /** Rejects with `UnusablePdf` if it's the whole file that can't be read, not only this page. */
  draw(place: PdfPlace, region: Region, signal: AbortSignal): Promise<ImageBitmap>;
  /** How many pages one of the document's PDFs has. Rejects with `UnusablePdf`. */
  count(fileId: string): Promise<number>;
  close(): void;
}

/** Every PDF a document uses, each opened when one of its pages is needed. */
export function createPdfPages(docPath: () => string): PdfPages {
  const files = new Map<string, Promise<PdfFile>>();
  const forget = (id: string, file: Promise<PdfFile>) => {
    if (files.get(id) === file) files.delete(id);
    file.then((opened) => opened.close(), () => {});
  };
  const open = (id: string) => {
    const file = files.get(id) ?? stored(docPath, id).then(openPdf);
    files.set(id, file);
    return file;
  };
  return {
    async draw({ file: id, page }, region, signal) {
      const file = open(id);
      try {
        const opened = await file;
        signal.throwIfAborted();
        return await opened.draw(page, region, signal);
      } catch (error) {
        if (signal.aborted || !(await file.then((opened) => opened.isBroken(), () => true))) throw error;
        forget(id, file);
        throw new UnusablePdf("It can't be read.");
      }
    },
    async count(id) {
      const file = open(id);
      try {
        return (await file).pageCount;
      } catch {
        forget(id, file);
        throw new UnusablePdf("It can't be read.");
      }
    },
    close() {
      for (const [id, file] of files) forget(id, file);
    },
  };
}
