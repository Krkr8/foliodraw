import type { PageSize } from "../../shared/types";
import { openPdf, partsOf, UnusablePdf } from "./pdfFile";

export const isPdf = ({ name, type }: File) => type === "application/pdf" || /\.pdf$/i.test(name);

/** The sizes of a PDF's pages. Rejects with a message for the user. */
export async function readSizes(file: File): Promise<PageSize[]> {
  if (!isPdf(file)) throw new UnusablePdf("Only PDFs can be imported here.");
  const pdf = await openPdf(partsOf(file));
  try {
    return await pdf.sizes();
  } catch {
    throw new UnusablePdf("It's damaged, or it isn't a PDF.");
  } finally {
    pdf.close();
  }
}

/** Makes a document from a PDF and returns its path. Rejects with a message for the user. */
export async function importPdf(file: File, folder: string): Promise<string> {
  const sizes = await readSizes(file);
  return window.folio.vault.importPdf(folder, file.name.replace(/\.pdf$/i, ""), file, sizes);
}
