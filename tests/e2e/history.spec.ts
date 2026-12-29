import { expect, test } from "@playwright/test";
import { readdir, readFile, truncate, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir } from "./app";
import { drawRectangle } from "./draw";

const live = (page: import("@playwright/test").Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type));

test("restores an earlier version, and can go back again", async () => {
  const vault = await tempDir();
  const userData = await tempDir();
  const first = await launchApp({ vault });
  await drawRectangle(first.page);
  await first.close();
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));

  const { page, close } = await launchApp({ userData }); // records the rectangle
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await drawRectangle(page, 800, 500);
  await drawRectangle(page, 600, 500);
  expect(await live(page)).toEqual(["rectangle", "rectangle"]);

  const openHistory = async () => {
    await page.getByTestId("main-menu-trigger").click();
    await page.getByText("Version history").click();
    return page.getByRole("dialog", { name: "Version history" });
  };
  let dialog = await openHistory();
  await expect(dialog.getByRole("option")).toHaveCount(2); // empty at first, then the rectangle
  await expect(dialog.locator("canvas")).toBeVisible();
  await dialog.getByRole("button", { name: "Restore" }).click();
  await expect(dialog).toBeHidden();
  expect(await live(page)).toEqual(["rectangle"]);

  dialog = await openHistory();
  await expect(dialog.getByRole("option")).toHaveCount(3); // what was there before restoring
  await dialog.getByRole("button", { name: "Restore" }).click();
  await expect.poll(() => live(page)).toEqual(["rectangle", "rectangle"]);
  await close();
});

test("recovers a damaged whiteboard and says so", async () => {
  const vault = await tempDir();
  const userData = await tempDir();
  const first = await launchApp({ vault });
  await drawRectangle(first.page);
  await first.close();
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));
  await (await launchApp({ userData })).close();

  const folder = join(vault, "Test.folio/pages");
  const file = join(folder, (await readdir(folder))[0]!);
  await truncate(file, Math.floor((await stat(file)).size / 2));
  const { page, close } = await launchApp({ userData });
  await expect(page.getByRole("status", { name: "Recovered" })).toContainText("damaged");
  expect(await live(page)).toEqual(["rectangle"]);
  await close();
  expect(JSON.parse(await readFile(file, "utf8")).elements).toHaveLength(1);
});
