import { expect, type Page } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { tempDir, type LaunchedApp } from "./app";

/** Exports through the menu and answers the "Save as" window with a file in a test folder. */
export async function exportAs({ app, page }: LaunchedApp, format: string, change?: (dialog: ReturnType<Page["getByRole"]>) => Promise<unknown>, timeout = 25_000) {
  const folder = await tempDir();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const { defaultPath } = args.at(-1) as { defaultPath: string };
      return { canceled: false, filePath: `${folder}/${defaultPath.split(/[\\/]/).at(-1)}` };
    }) as never;
  }, folder);
  await page.getByTestId("main-menu-trigger").click();
  await page.getByText("Export…").click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByRole("radio", { name: format }).check();
  await change?.(dialog);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden({ timeout }); // the largest pictures take a few seconds
  const [name] = await readdir(folder);
  return Object.assign(await readFile(join(folder, name!)), { fileName: name! });
}

export interface ReadPdf {
  title: unknown;
  /** In points: 72 are one inch. */
  sizes: [number, number][];
  text: string[];
  /** How many lines, curves and fills each page draws. */
  drawn: number[];
  images: number[];
}

export async function readPdf(file: Buffer): Promise<ReadPdf> {
  const pdf = await getDocument({ data: new Uint8Array(file), verbosity: 0, useSystemFonts: false }).promise;
  const { info } = await pdf.getMetadata();
  const read: ReadPdf = { title: (info as { Title?: unknown }).Title, sizes: [], text: [], drawn: [], images: [] };
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const [x, y, right, top] = page.view as [number, number, number, number];
    read.sizes.push([Math.round(right - x), Math.round(top - y)]);
    const { items } = await page.getTextContent();
    read.text.push(items.map((item) => ("str" in item ? item.str : "")).join(""));
    const { fnArray } = await page.getOperatorList();
    read.drawn.push(fnArray.length);
    read.images.push(fnArray.filter((kind) => kind === OPS.paintImageXObject).length);
  }
  await pdf.loadingTask.destroy();
  return read;
}
