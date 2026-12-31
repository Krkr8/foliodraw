import type { PdfPlace } from "../../shared/types";
import { calm } from "../calm";
import type { Region } from "./pageImages";
import { openPdf, UnusablePdf, type PdfFile, type PdfSource } from "./pdfFile";

const FIRST_PART = 64 * 1024;
/**
 * pdf.js keeps fonts and full-size pictures of the pages it drew, 200 MB with
 * large scans, and only gives them back when the file is closed. The next jump
 * takes 0.1 to 0.2 s longer then, and up to 0.5 s with large scans on Windows.
 */
const IDLE_MS = 4000;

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
  /** How often each file is being used right now, and when it may be closed. */
  const uses = new Map<string, { count: number; idle?: ReturnType<typeof setTimeout> }>();
  const forget = (id: string, file: Promise<PdfFile>) => {
    if (files.get(id) === file) files.delete(id);
    file.then((opened) => opened.close(), () => {});
  };
  /** Does something with a file, which gets opened if it isn't. */
  const using = async <T>(id: string, action: (file: PdfFile) => T | Promise<T>, isStopped = () => false): Promise<T> => {
    const file = files.get(id) ?? stored(docPath, id).then(openPdf);
    files.set(id, file);
    const use = uses.get(id) ?? { count: 0 };
    uses.set(id, use);
    clearTimeout(use.idle);
    use.count++;
    try {
      return await action(await file);
    } catch (error) {
      if (isStopped() || !(await file.then((opened) => opened.isBroken(), () => true))) throw error;
      forget(id, file);
      throw new UnusablePdf("It can't be read.");
    } finally {
      use.count--;
      calm.worked();
      const current = files.get(id);
      if (!use.count && current) use.idle = setTimeout(() => forget(id, current), IDLE_MS);
    }
  };
  return {
    draw: ({ file, page }, region, signal) =>
      using(
        file,
        (opened) => {
          signal.throwIfAborted();
          return opened.draw(page, region, signal);
        },
        () => signal.aborted,
      ),
    count: (id) => using(id, ({ pageCount }) => pageCount),
    close() {
      calm.worked();
      for (const { idle } of uses.values()) clearTimeout(idle);
      for (const [id, file] of files) forget(id, file);
    },
  };
}
