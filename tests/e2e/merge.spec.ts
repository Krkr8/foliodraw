import { expect, test, type Page } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { updateMarks } from "../../src/shared/marks";
import type { PageFile } from "../../src/shared/types";
import { Vault } from "../../src/main/vault/vault";
import { launchApp, tempDir } from "./app";
import { drawRectangle } from "./draw";
import { drag } from "./pointer";

/** The number of the device that isn't here. */
const OTHER = 77;

async function open() {
  const [vault, userData] = [await tempDir(), await tempDir()];
  const files = new Vault(vault, "test-device");
  const path = await files.createDocument("", "Test");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: [path] }));
  const folder = join(vault, path, "pages");
  const file = join(folder, (await readdir(folder))[0]!);
  const read = async (): Promise<PageFile> => JSON.parse(await readFile(file, "utf8"));
  return { vault, files, read, write: (page: PageFile) => writeFile(file, JSON.stringify(page)), ...(await launchApp({ userData })) };
}
type Changes = Record<string, unknown>;
/** What the other device made of a page. */
const change = (page: PageFile, changes: (shape: PageFile["elements"][number]) => Changes | null, more: object[] = []) => {
  const elements = page.elements.map((shape) => {
    const changed = changes(shape);
    return changed ? { ...shape, ...changed, version: shape.version + 1, versionNonce: 1 } : shape;
  });
  return updateMarks(page, { ...page, elements: [...elements, ...more] as PageFile["elements"] }, OTHER);
};
const visible = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map(({ id, x, strokeColor }) => ({ id, x, strokeColor })));
/** The same as someone moving everything, without the time that takes. */
const moveAll = (page: Page, x: number) =>
  page.evaluate((x) => {
    const api = window.__excalidraw;
    api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((e) => ({ ...e, x, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) })) as never });
  }, x);

test("two devices change the same shape, and both changes stay", async () => {
  const { read, write, files, page, close } = await open();
  await drawRectangle(page, 500, 300);
  await expect.poll(async () => (await read()).elements.length).toBe(1);
  const before = await read();
  await moveAll(page, 33);
  await write(change(before, () => ({ strokeColor: "#e03131" })));
  const both = [expect.objectContaining({ x: 33, strokeColor: "#e03131" })];
  await expect.poll(() => visible(page)).toEqual(both);
  await expect.poll(async () => (await read()).elements).toEqual(both);

  // The same property twice: one wins, and the other is in the history.
  const again = await read();
  await moveAll(page, 44);
  await write(change(change(again, () => ({ x: 55 })), () => ({ x: 66 })));
  await expect.poll(async () => (await visible(page))[0]!.x).toBe(66);
  await close();
  const versions = await files.versions(before.folio.id);
  const old = await Promise.all(versions.map(({ id }) => files.readVersion(before.folio.id, id)));
  expect(old.map(({ elements }) => elements[0]?.x)).toContain(44);
});

test("two devices erase parts of the same stroke, and only one way of cutting it shows", async () => {
  const { read, write, page, close } = await open();
  await page.keyboard.press("p");
  await drag(page, [500, 400], [1000, 400]);
  await expect.poll(async () => (await read()).elements.length).toBe(1);
  const before = await read();
  await page.keyboard.press("e");
  await drag(page, [750, 340], [750, 460]);
  await expect.poll(async () => (await read()).elements.length).toBe(3);
  const [stroke] = before.elements;
  // The other device hasn't seen that, and changed the stroke more often.
  const theirs = change(change(before, () => ({ x: 1 })), ({ id }) => ({ isDeleted: true, customData: { cutBy: "theirs" }, id }), [
    { ...stroke, id: "piece", index: "a9", version: 1, versionNonce: 5, customData: { cut: { id: "theirs", of: stroke!.id, as: "piece" } } },
  ]);
  await write(theirs);
  const shown = async () => (await visible(page)).map(({ id }) => id);
  await expect.poll(shown).toEqual(["piece"]);
  await close();
  expect((await read()).elements.filter(({ isDeleted }) => !isDeleted).map(({ id }) => id)).toEqual(["piece"]);
});

test("a page that was just written on can be deleted, and stays deleted", async () => {
  const [vault, userData] = [await tempDir(), await tempDir()];
  const files = new Vault(vault, "test-device");
  const path = await files.createDocument("", "Notes", "notebook");
  const { pages } = await files.open(path);
  await files.addPage(path, pages[0]!.id);
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: [path] }));
  const { page, close } = await launchApp({ userData });
  await drawRectangle(page, 600, 300);
  await page.getByRole("button", { name: "Page menu" }).click();
  await page.getByRole("menuitem", { name: "Delete page" }).click();
  await expect(page.getByText("Page 1 was deleted.")).toBeVisible();
  await page.waitForTimeout(1500); // longer than a page waits to be saved
  await close();
  expect((await files.open(path)).pages.map(({ id }) => id)).not.toContain(pages[0]!.id);
  expect(await files.deletedPages(path)).toHaveLength(1);
});
