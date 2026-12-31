import { PDFDocument } from "@cantoo/pdf-lib";
import { expect, test, type Page } from "@playwright/test";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makePdf, type TestPage } from "../pdfs";
import { launchApp, tempDir, type LaunchedApp } from "./app";
import { exportAs, readPdf } from "./exporting";
import { A4, linesUp, look, pdf, UNITS } from "./pdfLook";

/** Where a blue square goes on a page, in points from its top left corner. */
const PLACE = { x: 30, y: 25, size: 30 };
const writeOn = (page: Page, numbers: number[]) =>
  page.evaluate(
    ([numbers, x, y, size]) => {
      const slots = (window as any).__slots();
      const boxes = numbers.map((number) => ({ id: `blue${number}`, type: "rectangle", x: slots[number - 1].x + x, y: slots[number - 1].y + y, width: size, height: size, angle: 0, strokeColor: "transparent", backgroundColor: "#0000ff", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false }));
      window.__excalidraw.updateScene({ elements: [...window.__excalidraw.getSceneElementsIncludingDeleted(), ...boxes] as never });
    },
    [numbers, PLACE.x * UNITS, PLACE.y * UNITS, PLACE.size * UNITS] as const,
  );

/** Opens an exported file as a document of its own. */
async function reopen({ page }: LaunchedApp, file: Buffer) {
  const path = join(await tempDir(), "Exported.pdf");
  await writeFile(path, file);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Import PDF" }).first().click()]);
  await chooser.setFiles(path);
  await expect(page.getByRole("treeitem", { name: "Exported", exact: true })).toHaveAttribute("aria-selected", "true");
}

test("writing is at the same place in the exported PDF, also on turned and cropped pages", async () => {
  const pages: TestPage[] = [{}, { turned: 90 }, { crop: [40, 600, 300, 200] }, { crop: [40, 600, 300, 200], turned: 270 }];
  const small = { width: 300 * UNITS, height: 200 * UNITS };
  const sizes = [A4, { width: A4.height, height: A4.width }, small, { width: small.height, height: small.width }];
  /** Where the red square of the original is on each page, in points from the top left. */
  const red = [{ x: 50, y: 100, size: 100 }, { x: 842 - 200, y: 50, size: 100 }, { x: 10, y: 58, size: 100 }, { x: 58, y: 300 - 110, size: 100 }];
  const app = await launchApp({ pdf: await pdf(pages, sizes) });
  const { page } = app;
  await look(page, { zoom: { value: 0.25 }, scrollY: 400 });
  await page.waitForFunction(() => (window as any).__slots().length === 4);
  await writeOn(page, [1, 2, 3, 4]);
  const file = await exportAs(app, "PDF");
  expect(file.fileName).toBe("Test.pdf");
  const { text, sizes: exported } = await readPdf(file);
  expect(text).toEqual(["Page 1", "Page 2", "Page 3", "Page 4"]);
  expect(exported).toEqual([[595, 842], [595, 842], [300, 200], [300, 200]]);

  await reopen(app, file);
  await page.waitForFunction(() => (window as any).__slots?.().length === 4 && !window.__excalidraw.getSceneElements().length);
  for (const number of [1, 2, 3, 4]) {
    await page.evaluate((number) => {
      const slot = (window as any).__slots()[number - 1];
      window.__excalidraw.updateScene({ appState: { zoom: { value: 0.6 as never }, scrollY: 80 / 0.6 - slot.y } });
    }, number);
    await linesUp(page, number, red[number - 1]!);
    await linesUp(page, number, PLACE, "blue");
  }
  await app.close();
});

test("pages in between keep their paper, unless it's left out; the PDF's pages stay", async () => {
  const app = await launchApp({ pdf: await pdf([{}, {}]) });
  const { page } = app;
  await page.getByRole("button", { name: "Page menu" }).click();
  await page.getByRole("menuitem", { name: "Add page after" }).click();
  await expect(page.locator("[data-page='2 / 3']")).toBeVisible();
  const withPaper = await readPdf(await exportAs(app, "PDF"));
  const without = await readPdf(await exportAs(app, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Paper of pages you added" }).uncheck()));
  for (const read of [withPaper, without]) {
    expect(read.text).toEqual(["Page 1", "", "Page 2"]);
    expect(read.sizes[1]!.map((side, i) => Math.abs(side - [595, 842][i]!) <= 1)).toEqual([true, true]);
  }
  expect(withPaper.drawn[1]).toBeGreaterThan(without.drawn[1]! + 3);
  await app.close();
});

test("only the page in view, and pictures of it with the PDF behind the writing", async () => {
  const app = await launchApp({ pdf: await pdf([{}, {}]) });
  const { page } = app;
  await writeOn(page, [1]);
  const one = await readPdf(await exportAs(app, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Only page 1" }).check()));
  expect(one.text).toEqual(["Page 1"]);
  for (const format of ["PNG image", "SVG image"]) {
    const file = await exportAs(app, format);
    const colors = await page.evaluate(
      async ([bytes, type]) => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
        await image.decode();
        const canvas = Object.assign(document.createElement("canvas"), { width: 595, height: 842 });
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        context.drawImage(image, 0, 0, 595, 842);
        return [[100, 150], [45, 40], [400, 400]].map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data.slice(0, 3)]);
      },
      [[...file], format === "PNG image" ? "image/png" : "image/svg+xml"] as const,
    );
    expect(colors, format).toEqual([[255, 0, 0], [0, 0, 255], [255, 255, 255]]);
  }
  await app.close();
});

test("an answer written on a form's field is above it in the exported PDF, and other fields can still be filled in", async () => {
  const form = await PDFDocument.load(await makePdf([{}]));
  for (const [name, y] of [["answer", 842 - 60], ["other", 300]] as const) {
    const field = form.getForm().createTextField(name);
    field.setText(name);
    field.addToPage(form.getPage(0), { x: 20, y, width: 200, height: 45 });
  }
  const app = await launchApp({ pdf: { bytes: await form.save(), sizes: [A4] } });
  await writeOn(app.page, [1]);
  const file = await exportAs(app, "PDF");
  const fields = (await PDFDocument.load(file)).getForm().getFields();
  expect(fields.map((field) => field.getName())).toEqual(["other"]);
  await reopen(app, file);
  await app.page.waitForFunction(() => !window.__excalidraw.getSceneElements().length);
  await linesUp(app.page, 1, PLACE, "blue");
  await app.close();
});

test("a PDF that can't be taken apart is exported as pictures, and the app says so", async () => {
  const app = await launchApp({ pdf: { bytes: await makePdf([{}, {}], { damaged: true }), sizes: [A4, A4] } });
  const { page } = app;
  await linesUp(page, 1, { x: 50, y: 100, size: 100 });
  await writeOn(page, [2]);
  const dialog = page.getByRole("dialog", { name: "Export" });
  const [file] = await Promise.all([
    exportAs(app, "PDF"),
    expect(dialog).toContainText("its pages are in the new one as pictures", { timeout: 15_000 }).then(() => dialog.getByRole("button", { name: "Close" }).click()),
  ]);
  const { sizes, images } = await readPdf(file);
  expect(sizes).toEqual([[595, 842], [595, 842]]);
  expect(images).toEqual([1, 1]);
  await reopen(app, file);
  await page.waitForFunction(() => !window.__excalidraw.getSceneElements().length);
  await linesUp(page, 1, { x: 50, y: 100, size: 100 });
  await look(page, { zoom: { value: 0.6 }, scrollY: -(A4.height + 100) + 200 });
  await linesUp(page, 2, PLACE, "blue");
  await app.close();
});

test("a cancelled export leaves nothing in the temporary folder", async () => {
  const launched = await launchApp({ pdf: await pdf([{}, {}], [A4, A4]) });
  const { app, page, close } = launched;
  // It's cancelled at the last moment, while the parts are put together.
  await app.evaluate(({ ipcMain }) => {
    const { _invokeHandlers } = ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> };
    const finish = _invokeHandlers.get("pdf:finish")!;
    ipcMain.removeHandler("pdf:finish");
    ipcMain.handle("pdf:finish", async (...args) => {
      const finished = await finish(...args);
      await new Promise<void>((done) => Object.assign(globalThis, { letGo: done }));
      return finished;
    });
  });
  const folder = await app.evaluate(({ app }) => `${app.getPath("temp")}/foliodraw-export-${process.pid}`);
  const left = () => readdir(folder).catch(() => []);
  await page.getByTestId("main-menu-trigger").click();
  await page.getByText("Export…").click();
  await page.getByRole("dialog", { name: "Export" }).getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await left()).length).toBe(1);
  await page.getByRole("button", { name: "Cancel" }).click();
  await app.evaluate(() => (globalThis as unknown as { letGo(): void }).letGo());
  await expect.poll(left).toEqual([]);
  await close();
});
