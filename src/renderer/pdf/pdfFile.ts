import type { PDFDocumentProxy } from "pdfjs-dist";
import rendererSrc from "pdfjs-dist/build/pdf.renderer.min.mjs?url";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PageSize } from "../../shared/types";

/** Units on the canvas for one PDF point: 96 and 72 of them are an inch. */
const UNITS = 96 / 72;
/** How much is read at once. */
const PART = 256 * 1024;

/** Where a PDF is read from, a part at a time. */
export interface PdfSource {
  size: number;
  read(from: number, to: number): Promise<Uint8Array>;
}

export interface PdfFile {
  /** The size of every page as a PDF reader shows it: turned and cropped. */
  sizes(): Promise<PageSize[]>;
  close(): void;
}

/** The message is for the user. */
export class UnusablePdf extends Error {
  override name = "UnusablePdf";
}

export const partsOf = (file: Blob): PdfSource => ({
  size: file.size,
  read: async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer()),
});

/** pdf.js is large, and most sessions with only whiteboards never need it. */
const load = async () => {
  const pdfjs = await import("pdfjs-dist");
  Object.assign(pdfjs.GlobalWorkerOptions, { workerSrc, rendererSrc });
  return pdfjs;
};

export async function openPdf(source: PdfSource): Promise<PdfFile> {
  const { getDocument, PDFDataRangeTransport } = await load();
  let fail: (error: unknown) => void;
  const unreadable = new Promise<never>((_, reject) => (fail = reject));
  unreadable.catch(() => {}); // whoever waits for something from the file hears about it

  class Parts extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      source.read(begin, end).then((part) => this.onDataRange(begin, part), fail);
    }
  }
  const folder = new URL("/pdf/", location.href).href;
  const task = getDocument({
    range: new Parts(source.size, null),
    rangeChunkSize: PART,
    // Only what's needed is read, not the rest of the file in the background.
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: `${folder}cmaps/`,
    standardFontDataUrl: `${folder}standard_fonts/`,
    wasmUrl: `${folder}wasm/`,
    iccUrl: `${folder}iccs/`,
    enableXfa: false,
    verbosity: 0,
  });
  const orFail = <T>(work: Promise<T>) => Promise.race([work, unreadable]);

  let pdf: PDFDocumentProxy;
  try {
    pdf = await orFail(task.promise);
  } catch (error) {
    void task.destroy();
    const { name } = error as Error;
    if (name === "PasswordException") throw new UnusablePdf("It asks for a password. Save a copy without one in another app, and import that.");
    if (name === "InvalidPDFException" || name === "FormatError") throw new UnusablePdf("It's damaged, or it isn't a PDF.");
    throw new UnusablePdf("It can't be read.");
  }
  return {
    sizes: () =>
      orFail(
        Promise.all(
          Array.from({ length: pdf.numPages }, async (_, i) => {
            const page = await pdf.getPage(i + 1);
            const { width, height } = page.getViewport({ scale: UNITS });
            return { width, height };
          }),
        ),
      ),
    close: () => void task.destroy(),
  };
}
