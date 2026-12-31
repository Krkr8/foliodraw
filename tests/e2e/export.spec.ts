import { expect, test, type Page } from "@playwright/test";
import { launchApp, tempDir } from "./app";
import { drawRectangle } from "./draw";
import { exportAs, readPdf } from "./exporting";

async function write(page: Page, text: string) {
  await page.keyboard.press("t");
  await page.mouse.click(700, 300);
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
}

const png = (file: Buffer) => ({ width: file.readUInt32BE(16), height: file.readUInt32BE(20) });

test("Arabic text uses the app's handwriting font, without internet", async () => {
  const launched = await launchApp();
  const { page, close } = launched;
  // Excalidraw also lists a web address for every font; the app's policy ("csp") must stop all of them.
  const left: string[] = [];
  const isLocal = (url: string) => /^(app|data|blob|devtools):/.test(url);
  page.on("requestfinished", (request) => isLocal(request.url()) || left.push(request.url()));
  page.on("requestfailed", (request) => isLocal(request.url()) || request.failure()?.errorText === "csp" || left.push(request.url()));
  await page.reload();
  await page.waitForFunction(() => window.__excalidraw);
  // Ready before the first letter is typed, or its size would be measured wrong.
  await expect
    .poll(() => page.evaluate(() => [...document.fonts].filter((f) => f.unicodeRange.startsWith("U+600") && f.status === "loaded").map((f) => f.family.replaceAll('"', ""))))
    .toContain("Excalifont");
  await write(page, "مرحبا");
  const width = () => page.evaluate(() => window.__excalidraw.getSceneElements()[0]!.width);
  expect(await width()).toBeGreaterThan(20);
  const withFont = await exportAs(launched, "PNG image");
  expect(left).toEqual([]);

  await page.evaluate(() => {
    for (const sheet of document.styleSheets)
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const rule = sheet.cssRules[i]!;
        if (rule instanceof CSSFontFaceRule && rule.style.getPropertyValue("unicode-range").startsWith("U+600")) sheet.deleteRule(i);
      }
  });
  expect((await exportAs(launched, "PNG image")).equals(withFont)).toBe(false);
  await close();
});

test("an SVG brings the Arabic font along, but only when it's needed", async () => {
  const launched = await launchApp();
  await write(launched.page, "Hello");
  expect((await exportAs(launched, "SVG image")).toString()).not.toContain("U+600");
  await launched.page.evaluate(() => window.__excalidraw.updateScene({ elements: [] }));
  await write(launched.page, "مرحبا");
  const svg = (await exportAs(launched, "SVG image")).toString();
  expect(svg).toMatch(/@font-face\s*{[^}]*Excalifont[^}]*data:font\/woff2;base64,[^}]*U\+600/i);
  await launched.close();
});

test("exports to PNG, with and without background and only what's selected", async () => {
  const launched = await launchApp();
  const { page } = launched;
  await drawRectangle(page, 500, 300);
  const alone = png(await exportAs(launched, "PNG image"));
  expect(alone.width).toBeGreaterThan(240); // 120 wide, at twice the size
  await drawRectangle(page, 900, 300);
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { selectedElementIds: {} } }));
  const both = await exportAs(launched, "PNG image", (dialog) => expect(dialog.getByRole("checkbox", { name: "Only what's selected" })).toBeHidden());
  expect(png(both).width).toBeGreaterThan(900);
  const clear = await exportAs(launched, "PNG image", (dialog) => dialog.getByRole("checkbox", { name: "Background" }).uncheck());
  expect(clear.equals(both)).toBe(false);
  await page.evaluate(() => {
    const [first] = window.__excalidraw.getSceneElements();
    window.__excalidraw.updateScene({ appState: { selectedElementIds: { [first!.id]: true } } });
  });
  const selected = await exportAs(launched, "PNG image", (dialog) => dialog.getByRole("checkbox", { name: "Only what's selected" }).check());
  expect(png(selected)).toEqual(alone);
  await launched.close();
});

test("an enormous whiteboard still becomes a picture", async () => {
  const launched = await launchApp();
  await drawRectangle(launched.page, 500, 300);
  await launched.page.evaluate(() => {
    const [a] = window.__excalidraw.getSceneElements();
    window.__excalidraw.updateScene({ elements: [a!, { ...a!, id: "far", index: null, x: 60_000, y: 30_000 }] });
  });
  const { width } = png(await exportAs(launched, "PNG image"));
  expect(width).toBeGreaterThan(5_000);
  expect(width).toBeLessThanOrEqual(16_384);
  await launched.close();
});

test("an Excalidraw file has the shapes, and no deleted ones", async () => {
  const launched = await launchApp();
  const { page } = launched;
  await drawRectangle(page, 500, 300);
  await page.keyboard.press("Delete");
  await drawRectangle(page, 700, 300);
  await page.waitForTimeout(100);
  const file = JSON.parse((await exportAs(launched, "Excalidraw file")).toString());
  expect(file).toMatchObject({ type: "excalidraw", version: 2 });
  expect(file.elements.map((e: { type: string; isDeleted: boolean }) => [e.type, e.isDeleted])).toEqual([["rectangle", false]]);
  await launched.close();
});

test("Excalidraw's export shortcut opens FolioDraw's export", async () => {
  const { page, close } = await launchApp();
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog.getByText("There's nothing to export yet")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(100);
  await expect(dialog).toBeHidden();
  await close();
});

test("the shape library is kept between starts", async () => {
  const userData = await tempDir();
  const vault = await tempDir();
  const open = async () => {
    const launched = await launchApp({ userData });
    return launched;
  };
  const first = await open();
  await first.page.evaluate((vault) => window.folio.vault.use(vault).then(() => window.folio.vault.createDocument("", "A")).then((path) => window.folio.vault.opened(path)), vault);
  await first.page.reload();
  await first.page.waitForFunction(() => window.__excalidraw);
  await drawRectangle(first.page);
  await first.page.evaluate(() => {
    const elements = window.__excalidraw.getSceneElements();
    return window.__excalidraw.updateLibrary({ libraryItems: [{ id: "box", status: "unpublished", created: 1, elements }] as never });
  });
  await first.page.waitForTimeout(300);
  await first.close();
  const second = await open();
  const items = () =>
    second.page.evaluate(async () => {
      let ids: string[] = [];
      await window.__excalidraw.updateLibrary({ libraryItems: (current) => ((ids = current.map(({ id }) => id)), current) });
      return ids;
    });
  await expect.poll(items).toEqual(["box"]);
  await second.close();
});

test("exports a whiteboard as a PDF page of its size", async () => {
  const launched = await launchApp();
  const { page } = launched;
  await drawRectangle(page, 500, 300);
  await write(page, "Hello");
  const { width, height } = await page.evaluate(() => {
    const shapes = window.__excalidraw.getSceneElements();
    const [left, top] = [Math.min(...shapes.map((e) => e.x)), Math.min(...shapes.map((e) => e.y))];
    return { width: Math.max(...shapes.map((e) => e.x + e.width)) - left, height: Math.max(...shapes.map((e) => e.y + e.height)) - top };
  });
  const file = await exportAs(launched, "PDF");
  expect(file.fileName).toBe("Test.pdf");
  const pdf = await readPdf(file);
  expect(pdf.sizes).toHaveLength(1);
  expect(Math.abs(pdf.sizes[0]![0] - (width + 32) * 0.75)).toBeLessThan(3);
  expect(Math.abs(pdf.sizes[0]![1] - (height + 32) * 0.75)).toBeLessThan(3);
  expect(pdf.text).toEqual(["Hello"]);
  expect(pdf.title).toBe("Test");
  await launched.close();
});

test("Arabic text in a PDF can be searched and copied", async () => {
  const app = await launchApp();
  const { page } = app;
  // A test is faster than anyone: it types before the font is there.
  await expect.poll(() => page.evaluate(() => ["x = 2", "سلام"].every((text) => document.fonts.check("20px Excalifont", text)))).toBe(true);
  const lines = ["سلام", "مرحبا بالعالم", "المعادلة x = 2 مهمة 123", "الإسلام", "نعم أنا من لبنان", "لا في إلى على", "پژوهش گچ", "کتاب‌های می‌روم كتاب", "שלום עולם", "Hello office"];
  // The handwriting font, and one without Arabic letters: they come from the computer's own fonts.
  for (const [column, fontFamily] of [5, 6].entries()) {
    await page.evaluate((currentItemFontFamily) => window.__excalidraw.updateScene({ appState: { currentItemFontFamily } }), fontFamily);
    for (const [i, text] of lines.entries()) {
      await page.keyboard.press("t");
      await page.mouse.click(600 + column * 350, 150 + i * 55);
      await page.keyboard.insertText(text);
      await page.keyboard.press("Escape");
    }
  }
  const text = (await readPdf(await exportAs(app, "PDF"))).text.join("").normalize("NFKC");
  // In fonts of the computer, the sign inside of Persian words can be a text of its own, and some readers drop it.
  for (const word of new Set(lines.flatMap((line) => line.split(" ")))) expect.soft(text.split(word.normalize("NFKC")).length - 1, word).toBeGreaterThanOrEqual(word.includes("\u200c") ? 1 : 2);
  await app.close();
});

test("the fonts are ready before the first text, which would get the wrong size otherwise", async () => {
  for (const options of [{}, { notebook: 1 }]) {
    const { page, close } = await launchApp(options);
    const missing = () =>
      page.evaluate(() => ["Excalifont", "Nunito", "Lilita One", "Comic Shanns"].flatMap((family) => ["x = 2", "źdźbło", "Привет", "γειά", "سلام"].filter((text) => !document.fonts.check(`20px "${family}"`, text)).map((text) => `${family}: ${text}`)));
    await expect.poll(missing).toEqual([]);
    await close();
  }
});
