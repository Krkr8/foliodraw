import { openPdf, partsOf, UnusablePdf } from "./pdfFile";

export const isPdf = ({ name, type }: File) => type === "application/pdf" || /\.pdf$/i.test(name);

/** Makes a document from a PDF and returns its path. Rejects with a message for the user. */
export async function importPdf(file: File, folder: string): Promise<string> {
  if (!isPdf(file)) throw new UnusablePdf("Only PDFs can be imported here.");
  const pdf = await openPdf(partsOf(file));
  let sizes;
  try {
    sizes = await pdf.sizes();
  } catch {
    throw new UnusablePdf("It's damaged, or it isn't a PDF.");
  } finally {
    pdf.close();
  }
  return window.folio.vault.importPdf(folder, file.name.replace(/\.pdf$/i, ""), file, sizes);
}
