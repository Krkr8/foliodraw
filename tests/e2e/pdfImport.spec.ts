import { expect, test, type Page } from "@playwright/test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makePdf } from "../pdfs";
import { launchApp, tempDir } from "./app";

const item = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });

/** Chooses files in the window that "Import PDF…" opens. */
async function choose(page: Page, click: () => Promise<unknown>, files: string[]) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), click()]);
  await chooser.setFiles(files);
}

/** Drops a file from outside the app. */
async function drop(page: Page, selector: string, name: string, bytes: Uint8Array) {
  const data = await page.evaluateHandle(
    ([name, bytes]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: name.endsWith(".pdf") ? "application/pdf" : "text/plain" }));
      return transfer;
    },
    [name, [...bytes]] as const,
  );
  await page.dispatchEvent(selector, "dragover", { dataTransfer: data });
  await page.dispatchEvent(selector, "drop", { dataTransfer: data });
}

const opened = (page: Page, path: string) => page.evaluate((path) => window.folio.vault.open(path), path);

test("a chosen PDF becomes a document with its pages", async () => {
  const folder = await tempDir();
  const file = join(folder, "Lecture 3: Waves.pdf".replace(":", process.platform === "win32" ? "" : ":"));
  // The second page is turned, the third shows only a part, the fourth is both.
  await writeFile(file, await makePdf([{}, { turned: 90 }, { crop: [100, 200, 300, 150] }, { size: [600, 400], crop: [0, 0, 200, 400], turned: 270 }]));
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, document: null });
  await choose(page, () => page.getByRole("button", { name: "Import PDF" }).first().click(), [file]);
  await expect(item(page, "Lecture 3 Waves")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-page='1 / 4']")).toBeVisible();

  const { document, pages } = await opened(page, "Lecture 3 Waves.folio");
  expect(document.kind).toBe("pdf");
  const sizes = pages.map(({ size }) => [size!.v.width, size!.v.height].map((n) => Math.round((n * 72) / 96)));
  expect(sizes).toEqual([[595, 842], [842, 595], [300, 150], [400, 200]]);
  const assets = join(vault, "Lecture 3 Waves.folio", "assets");
  const [asset] = await readdir(assets);
  expect((await readFile(join(assets, asset!))).equals(await readFile(file))).toBe(true);
  await close();
});

test("dropping files on a folder imports them there", async () => {
  const vault = await tempDir();
  await mkdir(join(vault, "Physics"));
  const { page, close } = await launchApp({ vault, document: null });
  await drop(page, "[data-path=Physics]", "Waves.pdf", await makePdf([{}]));
  await expect(item(page, "Waves")).toHaveAttribute("aria-selected", "true");
  expect((await opened(page, "Physics/Waves.folio")).pages).toHaveLength(1);
  await drop(page, "[data-path=Physics]", "Waves.pdf", await makePdf([{}, {}]));
  await expect(item(page, "Waves 2")).toHaveAttribute("aria-selected", "true");
  await close();
});

test("a PDF dropped on a whiteboard is imported next to it, and the whiteboard stays", async () => {
  const { page, close } = await launchApp();
  await drop(page, "canvas.interactive", "Waves.pdf", await makePdf([{}]));
  await expect(item(page, "Waves")).toHaveAttribute("aria-selected", "true");
  await expect(item(page, "Test")).toBeVisible();
  await close();
});

test("says why a file can't be used, and leaves nothing behind", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, document: null });
  const problem = page.getByRole("navigation").getByRole("alert");
  const whole = await makePdf([{}, {}]);
  for (const [name, bytes, text] of [
    ["Secret.pdf", await makePdf([{}], { password: "abc" }), "asks for a password"],
    ["Half.pdf", whole.slice(0, 200), "damaged"],
    ["Letter.pdf", new TextEncoder().encode("Dear reader"), "isn't a PDF"],
    ["Empty.pdf", new Uint8Array(), "isn't a PDF"],
    ["Notes.txt", new TextEncoder().encode("Dear reader"), "Only PDFs"],
  ] as const) {
    await drop(page, ".tree", name, bytes);
    await expect(problem).toContainText(text);
    if (name.endsWith(".pdf")) await expect(problem).toContainText(name);
  }
  expect((await readdir(vault)).filter((name) => name !== ".foliodraw")).toEqual([]);
  // The next one that works clears the message.
  await drop(page, ".tree", "Good.pdf", whole);
  await expect(item(page, "Good")).toHaveAttribute("aria-selected", "true");
  await expect(problem).toBeHidden();
  await close();
});

test("several files at once: the good ones are imported, the others named", async () => {
  const folder = await tempDir();
  const files = ["One.pdf", "Two.pdf", "Bad.pdf"].map((name) => join(folder, name));
  await writeFile(files[0]!, await makePdf([{}]));
  await writeFile(files[1]!, await makePdf([{}, {}]));
  await writeFile(files[2]!, "no");
  const { page, close } = await launchApp({ document: null });
  await choose(page, async () => {
    await page.getByRole("tree").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Import PDF…" }).click();
  }, files);
  await expect(item(page, "Two")).toBeVisible();
  await expect(item(page, "One")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("navigation").getByRole("alert")).toContainText("Bad.pdf");
  await close();
});

test("a file of 1,000 pages is there quickly", async () => {
  const folder = await tempDir();
  await writeFile(join(folder, "Book.pdf"), await makePdf(Array.from({ length: 1000 }, () => ({}))));
  const { page, close } = await launchApp({ document: null });
  const start = Date.now();
  await choose(page, () => page.getByRole("button", { name: "Import PDF" }).first().click(), [join(folder, "Book.pdf")]);
  await expect(page.locator("[data-page='1 / 1000']")).toBeVisible({ timeout: 15_000 });
  console.log(`importing 1,000 pages: ${Date.now() - start} ms`);
  expect(Date.now() - start).toBeLessThan(process.env.CI ? 10_000 : process.platform === "win32" ? 6_000 : 4_000);
  await close();
});

test("closing the app waits for an import", async () => {
  const vault = await tempDir();
  const { app, page } = await launchApp({ vault });
  const bytes = [...(await makePdf([{}]))];
  await page.evaluate((bytes) => {
    const file = new File([new Uint8Array(bytes)], "Long.pdf");
    void window.folio.vault.importPdf("", "Long", file, Array.from({ length: 2000 }, () => ({ width: 794, height: 1123 })));
  }, bytes);
  await expect.poll(async () => (await readdir(vault)).some((name) => name.startsWith(".new-")), { intervals: [5] }).toBe(true);
  await app.close();
  expect((await readdir(vault)).filter((name) => name.startsWith(".new-"))).toEqual([]);
  expect(await readdir(join(vault, "Long.folio", "pages"))).toHaveLength(2000);
});

test("closing the app right after choosing PDFs still imports them", async () => {
  const vault = await tempDir();
  const folder = await tempDir();
  const files = ["Book.pdf", "Slides.pdf"].map((name) => join(folder, name));
  await writeFile(files[0]!, await makePdf(Array.from({ length: 300 }, () => ({}))));
  await writeFile(files[1]!, await makePdf([{}, {}]));
  const { app, page } = await launchApp({ vault, document: null });
  await choose(page, () => page.getByRole("button", { name: "Import PDF" }).first().click(), files);
  await app.close();
  expect(await readdir(join(vault, "Book.folio", "pages"))).toHaveLength(300);
  expect(await readdir(join(vault, "Slides.folio", "pages"))).toHaveLength(2);
});
