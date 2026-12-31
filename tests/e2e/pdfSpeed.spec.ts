import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir } from "./app";
import { exportAs } from "./exporting";
import { goTo } from "./pages";
import { cleanUp, isMeasured, measureFrames, memoryOf, openingTime, scrollThrough, writeLines } from "./speed";

/** A book: 45 lines of text on each page. */
async function book() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const words = "the pages of a long book have many words that all have to be drawn again and again".split(" ");
  for (let number = 0; number < 500; number++) {
    const page = pdf.addPage([595, 842]);
    const lines = Array.from({ length: 45 }, (_, line) => Array.from({ length: 14 }, (_, i) => words[(number * 7 + line * 5 + i * 3) % words.length]).join(" "));
    page.drawText(lines.join("\n"), { x: 50, y: 780, size: 12, lineHeight: 16, font });
  }
  return pdf.save();
}

/** Scans: a picture of 12 megapixels on each page, each one a file of its own. */
async function scans(page: Page) {
  const picture = Buffer.from(
    await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(3000, 4000);
      const context = canvas.getContext("2d")!;
      const paper = context.createLinearGradient(0, 0, 3000, 4000);
      paper.addColorStop(0, "#f4ead8");
      paper.addColorStop(1, "#b9ad98");
      context.fillStyle = paper;
      context.fillRect(0, 0, 3000, 4000);
      context.fillStyle = "#222";
      context.font = "60px serif";
      for (let y = 200; y < 3900; y += 80) context.fillText(`Handwriting looks like this, more or less, in line ${y / 40} of the page that was scanned`, 200, y);
      const { data } = context.getImageData(0, 0, 3000, 4000);
      for (let i = 0; i < data.length; i += 4) for (const at of [0, 1, 2]) data[i + at]! += Math.random() * 12 - 6;
      context.putImageData(new ImageData(data, 3000, 4000), 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.6 })).arrayBuffer());
      let text = "";
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    }),
    "base64",
  );
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 100; i++) {
    const image = await pdf.embedJpg(picture);
    pdf.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  }
  return pdf.save();
}

/** Milliseconds until the page in the middle of the window has something on it. */
const shownAfter = (page: Page) =>
  page.evaluate(async () => {
    const start = performance.now();
    const paper = document.querySelector<HTMLCanvasElement>("canvas.paper")!;
    const isShown = () => {
      const { data } = paper.getContext("2d")!.getImageData(paper.width >> 1, paper.height >> 2, 2, paper.height >> 1);
      return data.some((value, i) => i % 4 < 3 && value < 200);
    };
    while (!isShown()) await new Promise((done) => requestAnimationFrame(done));
    return performance.now() - start;
  });

for (const [what, pages, make] of [
  ["500 pages of text", 500, book],
  ["100 pages with pictures of 12 megapixels", 100, scans],
] as const) {
  test(`a PDF with ${what} opens quickly and stays smooth`, { tag: "@speed" }, async () => {
    test.skip(!isMeasured, "measured on the maintainer's laptop only");
    test.setTimeout(90_000);
    const launched = await launchApp({ document: "Short" });
    const { app, page, close } = launched;
    const bytes = await make(page);
    const path = join(await tempDir(), "Long.pdf");
    await writeFile(path, bytes);
    let start = performance.now();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Import PDF" }).first().click()]);
    await chooser.setFiles(path);
    await expect(page.locator(`[data-page='1 / ${pages}']`)).toBeVisible({ timeout: 20_000 });
    console.log(`${what}, ${(bytes.length / 1e6).toFixed(0)} MB, imported in ${(performance.now() - start).toFixed(0)} ms`);
    await page.getByRole("treeitem", { name: "Short" }).click();
    await expect(page.getByRole("toolbar", { name: "Pages" })).toBeHidden();
    await cleanUp(page);

    const opening = await openingTime(page, "Long", pages);
    console.log(`opening: ${opening.toFixed(0)} ms, the first page shows ${(await shownAfter(page)).toFixed(0)} ms later`);
    await page.waitForTimeout(500);

    let stop = await measureFrames(page);
    await scrollThrough(page, 40);
    const scrolling = await stop("scrolling through 40 pages");
    const arriving = await shownAfter(page);
    await goTo(page, pages - 10);
    const jumping = await shownAfter(page);
    console.log(`the page shows ${arriving.toFixed(0)} ms after scrolling, ${jumping.toFixed(0)} ms after a jump`);

    await page.evaluate(() => window.__excalidraw.setActiveTool({ type: "freedraw" }));
    stop = await measureFrames(page);
    await writeLines(page);
    const writing = await stop("writing");
    const peak = await memoryOf(app);
    await page.waitForTimeout(5500); // until the PDF is closed and its pictures are given back
    await cleanUp(page);
    const memory = await memoryOf(app);
    console.log(`memory: ${peak.toFixed(0)} MB while working, ${memory.toFixed(0)} MB at rest`);

    let most = 0;
    const watch = setInterval(() => void memoryOf(app).then((now) => (most = Math.max(most, now)), () => {}), 200);
    start = performance.now();
    const file = await exportAs(launched, "PDF");
    clearInterval(watch);
    console.log(`exported in ${(performance.now() - start).toFixed(0)} ms, ${(file.length / 1e6).toFixed(0)} MB, with at most ${most.toFixed(0)} MB of memory`);

    expect(opening).toBeLessThan(1000);
    expect(scrolling).toBeLessThanOrEqual(20);
    expect(writing).toBeLessThanOrEqual(20);
    expect(jumping).toBeLessThan(1000);
    expect(memory).toBeLessThan(550);
    expect(peak).toBeLessThan(800);
    expect(most).toBeLessThan(1000 + bytes.length / 1e6);
    await close();
  });
}
