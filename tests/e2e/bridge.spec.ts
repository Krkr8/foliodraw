import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { launchApp, tempDir } from "./app";

test("the page reaches the vault and gets readable errors", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, document: null });
  const result = await page.evaluate(async () => {
    const { vault } = window.folio;
    const path = await vault.createDocument("", "محاضرة ١");
    await vault.addAsset(path, "img1", "image/png", new Uint8Array([1, 2, 3]));
    const opened = await vault.open(path);
    const image = await vault.readAsset(path, "img1");
    const error = await vault.createDocument("", "a:b").catch((e: Error) => e.message);
    return { root: await vault.root(), path, pages: opened.pages.length, image: [...image.bytes], error };
  });
  expect(result).toEqual({ root: vault, path: "محاضرة ١.folio", pages: 1, image: [1, 2, 3], error: "A name can't contain :" });
  expect(await readFile(join(vault, "محاضرة ١.folio", "assets", "img1.png"))).toEqual(Buffer.from([1, 2, 3]));
  await close();
});

test("settings are kept between starts, without the device id", async () => {
  const userData = await tempDir();
  const first = await launchApp({ userData });
  await first.page.evaluate(() => window.folio.settings.set({ checkForUpdates: false }));
  await first.close();
  const second = await launchApp({ userData });
  expect(await second.page.evaluate(() => window.folio.settings.get())).toEqual({ ...DEFAULT_SETTINGS, checkForUpdates: false });
  await second.close();
});
