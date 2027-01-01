import { expect, test, type Page } from "@playwright/test";
import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { launchApp, tempDir, type LaunchedApp } from "./app";
import { drawRectangle } from "./draw";

/** Two computers: each app has its own vault and data, and there's one folder between them. */
async function computers(setUp: (files: Vault) => Promise<string | null> = async () => null, second = true) {
  const shared = await tempDir();
  const start = async (id: string, recent: string[]) => {
    const [vault, userData] = [await tempDir(), await tempDir()];
    const files = new Vault(vault, id);
    if (id === "one") {
      const path = await setUp(files);
      if (path) recent.push(path);
    }
    const settings = (sync: boolean) => writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent, deviceId: id, ...(sync && { sync: { vault, folder: shared } }) }));
    return { vault, userData, files, settings };
  };
  const [one, two] = [await start("one", []), await start("two", [])];
  await one.settings(true);
  await two.settings(true);
  const a = { ...one, ...(await launchApp({ userData: one.userData })) };
  const b = second ? { ...two, ...(await launchApp({ userData: two.userData })) } : null!;
  return { shared, a, b, close: () => Promise.all([a.close(), b?.close()]) };
}

const shapes = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map(({ id, x, strokeColor }) => ({ id, x: Math.round(x), strokeColor })));
const inTree = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
const openHere = async (page: Page, name: string) => {
  await inTree(page, name).click();
  await page.waitForFunction(() => window.__excalidraw && document.querySelector("canvas.interactive"));
};
const pick = ({ app }: LaunchedApp, folder: string) => app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })), folder);
const sign = (page: Page, name: RegExp) => page.getByRole("button", { name });

test("is turned on in the settings, and says what will happen first", async () => {
  const shared = await tempDir();
  const [first, second] = [await launchApp(), await launchApp({ document: "Other" })];
  await expect(sign(first.page, /^Sync/)).toHaveCount(0);
  for (const [i, one] of [first, second].entries()) {
    const { page } = one;
    await pick(one, shared);
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("radio", { name: "Off" })).toBeChecked();
    await settings.getByRole("radio", { name: "A folder" }).click();
    await expect(settings.getByText(i ? "1 document from another computer" : "Your document will be copied")).toBeVisible();
    if (!i) expect(await readdir(shared)).toEqual([]);
    await settings.getByRole("button", { name: "Start syncing" }).click();
    await expect(settings.getByText("Up to date")).toBeVisible();
    await expect(settings.getByText(shared)).toBeVisible();
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(sign(page, /^Sync: up to date/i)).toBeVisible();
  }
  await expect(inTree(second.page, "Test")).toBeVisible();
  await expect(inTree(first.page, "Other")).toBeVisible();

  await sign(first.page, /^Sync/).click();
  await first.page.getByRole("radio", { name: "Off" }).click();
  await expect(sign(first.page, /^Sync/)).toHaveCount(0);
  await Promise.all([first.close(), second.close()]);
});

test("doesn't use a folder inside the vault, and keeps to itself in one that holds other things", async () => {
  const [vault, cloud] = [await tempDir(), await tempDir()];
  await writeFile(join(cloud, "photo.jpg"), "a photo");
  await mkdir(join(vault, "Sub"));
  const one = await launchApp({ vault });
  const { page } = one;
  await page.getByRole("button", { name: "Settings" }).click();
  await pick(one, join(vault, "Sub"));
  await page.getByRole("radio", { name: "A folder" }).click();
  await expect(page.getByRole("alert")).toHaveText(/outside your vault/);
  await expect(page.getByRole("radio", { name: "Off" })).toBeChecked();
  await pick(one, cloud);
  await page.getByRole("radio", { name: "A folder" }).click();
  await page.getByRole("button", { name: "Start syncing" }).click();
  await expect(page.getByText("Up to date")).toBeVisible();
  expect((await readdir(cloud)).sort()).toEqual(["FolioDraw sync", "photo.jpg"]);
  await one.close();
});

test("shows what the other computer draws, but never during a stroke, and undo only takes back what was done here", async () => {
  const { a, b, close } = await computers((files) => files.createDocument("", "Test"));
  await openHere(b.page, "Test");
  await drawRectangle(a.page, 500, 300);
  await expect.poll(async () => (await shapes(b.page)).length).toBe(1);

  await b.page.keyboard.press("p");
  await b.page.mouse.move(700, 500);
  await b.page.mouse.down();
  await b.page.mouse.move(760, 520, { steps: 3 });
  await drawRectangle(a.page, 800, 300);
  // It's in the file by now, and the pen is still down.
  await expect.poll(async () => (await b.files.readPage("Test.folio", (await b.files.open("Test.folio")).pages[0]!.id)).page.elements.length, { timeout: 10_000 }).toBeGreaterThan(1);
  await b.page.waitForTimeout(300);
  expect(await shapes(b.page)).toHaveLength(2); // the first one and this stroke
  await b.page.mouse.up();
  await expect.poll(async () => (await shapes(b.page)).length).toBe(3);
  await expect.poll(async () => (await shapes(a.page)).length).toBe(3);

  await b.page.keyboard.press("Control+z");
  await expect.poll(async () => (await shapes(b.page)).length).toBe(2);
  await b.page.keyboard.press("Control+z");
  await expect.poll(async () => (await shapes(a.page)).length).toBe(2);
  expect((await shapes(b.page)).map(({ x }) => x).sort()).toEqual((await shapes(a.page)).map(({ x }) => x).sort());
  await close();
});

test("marks in the history what lost against the other computer, and it can be brought back", async () => {
  const { shared, a, b, close } = await computers((files) => files.createDocument("", "Test"));
  await openHere(b.page, "Test");
  await drawRectangle(a.page, 500, 300);
  await expect.poll(async () => (await shapes(b.page)).length).toBe(1);
  // Both are offline while they change the same thing.
  await rename(shared, `${shared}-away`);
  const color = ({ page }: { page: Page }, strokeColor: string, times: number) =>
    page.evaluate(([strokeColor, times]) => {
      const api = window.__excalidraw;
      for (let i = 0; i < times; i++) api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((e) => ({ ...e, strokeColor, version: e.version + 1, versionNonce: i + 1 })) });
    }, [strokeColor, times] as const);
  await color(a, "#e03131", 3);
  await color(b, "#1971c2", 1);
  await expect(sign(a.page, /^Sync: .*isn't there/)).toBeVisible();
  await expect(sign(b.page, /^Sync: .*isn't there/)).toBeVisible();
  await rename(`${shared}-away`, shared);
  for (const { page } of [a, b]) {
    await sign(page, /^Sync/).click();
    await page.getByRole("button", { name: "Sync now" }).click();
    await expect(page.getByText("Up to date")).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
  }
  await expect.poll(async () => (await shapes(b.page))[0]!.strokeColor).toBe("#e03131");
  // Marked on the computer that put the two together; the other one may only have its own version from before.
  const id = (await b.files.open("Test.folio")).pages[0]!.id;
  const conflicts = async ({ files }: { files: Vault }) => (await files.versions(id)).filter(({ isConflict }) => isConflict).length;
  await expect.poll(async () => (await conflicts(a)) + (await conflicts(b))).toBeGreaterThan(0);
  const history = async (page: Page) => {
    await page.getByTestId("main-menu-trigger").click();
    await page.getByText("Version history").click();
  };
  const marked = (await conflicts(b)) ? b : a;
  await history(marked.page);
  await expect(marked.page.getByRole("option", { name: /changed on two computers/i })).toHaveCount(await conflicts(marked));
  await marked.page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  await history(b.page);
  const colors = await Promise.all((await b.files.versions(id)).map(async (version) => (await b.files.readVersion(id, version.id)).elements[0]?.strokeColor));
  expect(colors).toContain("#1971c2");
  await b.page.getByRole("option").nth(colors.indexOf("#1971c2")).click();
  await b.page.getByRole("button", { name: "Restore" }).click();
  for (const { page } of [a, b]) await expect.poll(async () => (await shapes(page))[0]!.strokeColor).toBe("#1971c2");
  await close();
});

test("follows an open document that's renamed, and closes one that's deleted unless there's something new in it", async () => {
  const { a, b, close } = await computers(async (files) => {
    await files.createDocument("", "Second");
    return files.createDocument("", "Test");
  });
  await openHere(b.page, "Test");
  await a.files.rename("Test.folio", "Better name");
  await expect(inTree(b.page, "Better name")).toHaveAttribute("aria-selected", "true");
  await drawRectangle(b.page, 500, 300);
  await expect.poll(async () => (await shapes(a.page)).length).toBe(1);

  // Deleted there while someone writes in it here.
  await drawRectangle(b.page, 800, 300);
  await a.files.trash("Better name.folio");
  await expect(inTree(a.page, "Better name")).toHaveCount(0);
  await expect(inTree(a.page, "Better name")).toBeVisible({ timeout: 15_000 });
  await expect(inTree(b.page, "Better name")).toHaveAttribute("aria-selected", "true");
  expect(await shapes(b.page)).toHaveLength(2);

  await b.page.waitForTimeout(1500); // now both know everything
  await a.files.trash("Better name.folio");
  await expect(b.page.getByText("Nothing is open")).toBeVisible({ timeout: 15_000 });
  await expect(b.page.getByText("Better name was deleted on another computer")).toBeVisible();
  await expect(inTree(b.page, "Second")).toBeVisible();
  await expect(b.page.getByText("Couldn't save")).toHaveCount(0);
  await close();
});

test("sends the last stroke even if the app closes right after it", async () => {
  const { a, b } = await computers((files) => files.createDocument("", "Test"));
  await openHere(b.page, "Test");
  await drawRectangle(a.page, 500, 300);
  await a.close();
  await expect.poll(async () => (await shapes(b.page)).length).toBe(1);
  await b.close();
});

test("moves a notebook's pages only when the pen is up", async () => {
  const { a, b, close } = await computers(async (files) => {
    const path = await files.createDocument("", "Notes", "notebook");
    await files.addPage(path, null);
    return path;
  });
  await openHere(b.page, "Notes");
  const count = (page: Page) => page.evaluate(() => (window as unknown as { __slots(): unknown[] }).__slots().length);
  await expect.poll(() => count(b.page)).toBe(2);
  await b.page.keyboard.press("p");
  await b.page.mouse.move(600, 400);
  await b.page.mouse.down();
  await b.page.mouse.move(660, 420, { steps: 3 });
  await a.files.addPage("Notes.folio", null);
  await expect.poll(async () => (await b.files.open("Notes.folio")).pages.length, { timeout: 10_000 }).toBe(3);
  await b.page.waitForTimeout(300);
  expect(await count(b.page)).toBe(2);
  await b.page.mouse.up();
  await expect.poll(() => count(b.page)).toBe(3);
  await close();
});
