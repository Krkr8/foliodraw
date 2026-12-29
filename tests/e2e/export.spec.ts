import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir, type LaunchedApp } from "./app";
import { drawRectangle } from "./draw";

async function write(page: Page, text: string) {
  await page.keyboard.press("t");
  await page.mouse.click(700, 300);
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
}

/** Exports through the menu and answers the "Save as" window with a file in a test folder. */
async function exportAs({ app, page }: LaunchedApp, format: string, change?: (dialog: ReturnType<Page["getByRole"]>) => Promise<unknown>) {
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
  await expect(dialog).toBeHidden({ timeout: 20_000 }); // the largest pictures take a few seconds
  const end = { "PNG image": "png", "SVG image": "svg", "Excalidraw file": "excalidraw" }[format];
  return readFile(join(folder, `Test.${end}`));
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
