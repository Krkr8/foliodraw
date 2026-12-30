import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makePdf } from "../pdfs";
import { launchApp, tempDir } from "./app";
import { live, pagesOnDisk, stroke } from "./pages";

const UNITS = 96 / 72;
const TALL = { width: 595 * UNITS, height: 842 * UNITS };
const SLIDE = { width: 960, height: 540 };
const bar = (page: Page, text: string) => expect(page.locator(`[data-page='${text}']`)).toBeVisible();
const choose = async (page: Page, entry: string) => {
  await page.getByRole("button", { name: "Page menu" }).click();
  await page.getByRole("menuitem", { name: entry }).click();
};
const slides = async (count: number) => ({ bytes: await makePdf(Array.from({ length: count }, () => ({ size: [720, 405] as [number, number] }))), sizes: Array.from({ length: count }, () => SLIDE) });
/** What the pages are, in order: the number in the PDF, or "-" for one that was added. */
const kinds = async (vault: string) => (await pagesOnDisk(vault)).map(({ folio }) => folio.pdf?.page ?? "-").join("");

test("an empty page between a PDF's pages is as large as the one before it, and has the document's paper", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, pdf: { bytes: await makePdf([{}, { size: [720, 405] }, {}]), sizes: [TALL, SLIDE, TALL] } });
  await page.getByRole("button", { name: "Next page" }).click();
  await bar(page, "2 / 3");
  await choose(page, "Add page after");
  await bar(page, "3 / 4");
  expect(await kinds(vault)).toBe("12-3");
  expect((await pagesOnDisk(vault))[2]!.folio).toMatchObject({ size: { v: SLIDE }, paper: { v: null } });
  await page.getByRole("button", { name: "Next page" }).click();
  await bar(page, "4 / 4");
  await choose(page, "Add page before");
  await bar(page, "4 / 5");
  expect((await pagesOnDisk(vault))[3]!.folio.size!.v).toEqual(TALL);
  await close();
});

test("a PDF's pages can be moved, deleted and brought back, with what's written on them", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, pdf: await slides(3) });
  await choose(page, "Move down");
  await bar(page, "2 / 3");
  expect(await kinds(vault)).toBe("213");
  await choose(page, "Delete page");
  await bar(page, "2 / 2");
  expect(await kinds(vault)).toBe("23");
  await page.getByRole("status", { name: "Deleted" }).getByRole("button", { name: "Undo" }).click();
  await bar(page, "2 / 3");
  expect(await kinds(vault)).toBe("213");

  // Also one that nobody wrote on, later on, with a picture of what it is.
  await choose(page, "Delete page");
  await bar(page, "2 / 2");
  await choose(page, "Deleted pages…");
  const picture = page.getByRole("dialog").getByRole("img");
  await expect(picture).toBeVisible();
  const isRed = await picture.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const [red, green] = context.getImageData((canvas.width * 100) / 720, (canvas.height * 150) / 405, 1, 1).data;
    return red! > 200 && green! < 60;
  });
  expect(isRed).toBe(true);
  await page.getByRole("button", { name: "Bring back" }).click();
  await bar(page, "2 / 3");
  await close();
});

test("paper is only for pages without a page of the PDF, and turning follows the margin's side", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, pdf: await slides(2) });
  await choose(page, "Paper and margin…");
  const dialog = page.getByRole("dialog", { name: "Paper and margin" });
  await expect(dialog.getByText("Paper of pages you add")).toBeVisible();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await dialog.getByRole("radio", { name: "Dots" }).check();
  await dialog.getByRole("radio", { name: "Right" }).check();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.mouse.click(700, 60);
  await page.keyboard.press("ArrowLeft");
  await bar(page, "2 / 2");
  // Reading on past the end doesn't add pages.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("PageDown");
  await page.waitForTimeout(300);
  await bar(page, "2 / 2");
  // The button does.
  await page.getByRole("button", { name: "Add page" }).click();
  await bar(page, "3 / 3");
  await choose(page, "Paper and margin…");
  await expect(dialog.getByRole("combobox")).toHaveCount(1);
  await close();
});

test("a PDF's pages can be inserted into a notebook, and taken out again in one step", async () => {
  const vault = await tempDir();
  const file = join(await tempDir(), "Slides.pdf");
  await writeFile(file, (await slides(12)).bytes);
  const { page, close } = await launchApp({ vault, notebook: 3 });
  const insert = async (path: string) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), choose(page, "Insert PDF…")]);
    await chooser.setFiles(path);
  };
  await insert(file);
  await bar(page, "2 / 15");
  expect(await kinds(vault)).toBe("-123456789101112--");
  await stroke(page, 2, [300, 200], [500, 300]);
  await expect.poll(async () => live((await pagesOnDisk(vault))[1]!).length).toBe(1);
  await page.getByRole("status", { name: "Added" }).getByRole("button", { name: "Undo" }).click();
  await bar(page, "2 / 3");
  expect(await kinds(vault)).toBe("---");
  // Something that can't be used says so.
  await writeFile(file, "no");
  await insert(file);
  await expect(page.getByRole("status", { name: "Recovered" })).toContainText("Slides.pdf: It's damaged, or it isn't a PDF.");
  await close();
});

test("closing the app right after choosing a PDF still inserts it", async () => {
  const vault = await tempDir();
  const file = join(await tempDir(), "Slides.pdf");
  await writeFile(file, (await slides(200)).bytes);
  const { app, page } = await launchApp({ vault, notebook: 2 });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), choose(page, "Insert PDF…")]);
  await chooser.setFiles(file);
  await app.close();
  expect(await pagesOnDisk(vault)).toHaveLength(202);
});
