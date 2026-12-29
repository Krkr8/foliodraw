import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import rendererSrc from "pdfjs-dist/build/pdf.renderer.min.mjs?url";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PageSize } from "../../shared/types";
import type { Region } from "./pageImages";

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
  pageCount: number;
  /** The size of every page as a PDF reader shows it: turned and cropped. */
  sizes(): Promise<PageSize[]>;
  /** Draws a part of a page, which counts from 1. */
  draw(page: number, region: Region, signal: AbortSignal): Promise<ImageBitmap>;
  /** The file couldn't be read any more; it has to be opened again. */
  isBroken(): boolean;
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
  let isBroken = false;
  let reject: (error: unknown) => void;
  const unreadable = new Promise<never>((_, no) => (reject = no));
  const fail = (error: unknown) => {
    isBroken = true;
    reject(error);
  };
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
    pageCount: pdf.numPages,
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
    async draw(number, { scale, x, y, width, height }, signal) {
      const page = await orFail(pdf.getPage(number));
      signal.throwIfAborted();
      // pdf.js draws in a worker of its own and only hands the finished picture over.
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [width, height];
      let drawing: RenderTask | undefined;
      const stop = () => drawing?.cancel();
      signal.addEventListener("abort", stop);
      try {
        drawing = page.render({ canvas, viewport: page.getViewport({ scale: UNITS * scale, offsetX: -x, offsetY: -y }) });
        await orFail(drawing.promise);
        signal.throwIfAborted();
        return await createImageBitmap(canvas);
      } finally {
        signal.removeEventListener("abort", stop);
        canvas.width = 0; // gives its memory back now
        page.cleanup();
      }
    },
    isBroken: () => isBroken,
    close: () => void task.destroy(),
  };
}
