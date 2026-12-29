import { expect, test, type Page } from "@playwright/test";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir } from "./app";
import { goTo, live, onScreen, pagesOnDisk, STEP, stroke } from "./pages";

/** Which pages have shapes on the canvas, and how many. */
const shapes = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map(({ id, type, x, y }) => ({ id, type, x, y })));
const onDisk = async (vault: string) => (await pagesOnDisk(vault)).map((page) => live(page).map((e) => e.type));

async function withNotebook(pages: number) {
  const [vault, userData] = [await tempDir(), await tempDir()];
  const first = await launchApp({ vault, notebook: pages });
  await first.close();
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));
  return { vault, userData, ...(await launchApp({ userData })) };
}

test("keeps what's drawn on each page", async () => {
  const { vault, userData, page, close } = await withNotebook(3);
  await stroke(page, 1, [100, 200], [300, 260]);
  await goTo(page, 2);
  await stroke(page, 2, [150, 50], [350, 90]);
  const before = await shapes(page);
  await close();
  const files = await pagesOnDisk(vault);
  expect(files.map((file) => live(file).length)).toEqual([1, 1, 0]);
  // Saved with positions counted from the page's corner.
  expect(live(files[1]!)[0]!.x).toBeCloseTo(150, 0);
  expect(live(files[1]!)[0]!.y).toBeCloseTo(50, 0);
  const second = await launchApp({ userData });
  await expect.poll(() => shapes(second.page)).toHaveLength(2);
  const again = await shapes(second.page);
  for (const shape of before) {
    const same = again.find(({ id }) => id === shape.id)!;
    expect(same.x).toBeCloseTo(shape.x, 4);
    expect(same.y).toBeCloseTo(shape.y, 4);
  }
  // Only looking at it changes nothing.
  await second.page.waitForTimeout(500);
  await second.close();
  expect(await pagesOnDisk(vault)).toEqual(files);
});

test("undo works after scrolling far away, on the right page", async () => {
  const { vault, page, close } = await withNotebook(14);
  await stroke(page, 1, [100, 200], [300, 260]);
  await stroke(page, 1, [100, 400], [300, 460]);
  for (const number of [4, 8, 12]) {
    await goTo(page, number);
    await page.waitForTimeout(250);
  }
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await onDisk(vault)).map((page) => page.length)).toEqual([1, ...Array(13).fill(0)]);
  await page.keyboard.press("Control+Shift+z");
  await close();
  expect((await onDisk(vault)).map((page) => page.length)).toEqual([2, ...Array(13).fill(0)]);
});

test("a stroke across two pages belongs to the one with its middle", async () => {
  const { vault, page, close } = await withNotebook(2);
  await page.evaluate((y) => window.__excalidraw.updateScene({ appState: { scrollY: 400 - y } }), STEP);
  await stroke(page, 1, [100, 1000], [110, 1250]);
  await stroke(page, 1, [300, 1090], [310, 1340]);
  await close();
  expect(await onDisk(vault)).toEqual([["freedraw"], ["freedraw"]]);
});

test("a shape dragged to the next page is there after reopening, once", async () => {
  const { vault, userData, page, close } = await withNotebook(2);
  await page.evaluate((y) => window.__excalidraw.updateScene({ appState: { scrollY: 400 - y } }), STEP);
  const at = await onScreen(page, 1, 200, 900);
  await page.keyboard.press("r");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 100, at.y + 60, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => onDisk(vault)).toEqual([["rectangle"], []]);
  // By its edge, as it isn't filled.
  await page.mouse.move(at.x + 50, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 50, at.y + 300, { steps: 12 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  await expect.poll(() => onDisk(vault)).toEqual([[], ["rectangle"]]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => onDisk(vault)).toEqual([["rectangle"], []]);
  await page.keyboard.press("Control+Shift+z");
  await close();
  expect(await onDisk(vault)).toEqual([[], ["rectangle"]]);
  const second = await launchApp({ userData });
  await expect.poll(async () => (await shapes(second.page)).map(({ type }) => type)).toEqual(["rectangle"]);
  await second.close();
});

test("combines changes made outside with the open page", async () => {
  const { vault, page, close } = await withNotebook(2);
  await goTo(page, 2);
  await stroke(page, 2, [150, 50], [350, 90]);
  await expect.poll(() => onDisk(vault)).toEqual([[], ["freedraw"]]);
  const [, file] = await pagesOnDisk(vault);
  const [mine] = live(file!);
  const theirs = { ...mine!, id: "from-outside", type: "ellipse", index: "a5", x: 10, y: 20, width: 50, height: 50, version: 1, versionNonce: 1 };
  await writeFile(join(vault, "Test.folio/pages", `${file!.folio.id}.json`), JSON.stringify({ ...file, elements: [mine, theirs] }));
  await expect.poll(async () => (await shapes(page)).find(({ id }) => id === "from-outside"), { timeout: 4000 }).toMatchObject({ x: 10 - 397, y: 20 + STEP });
  await stroke(page, 2, [150, 150], [350, 190]);
  await close();
  expect((await onDisk(vault))[1]!.sort()).toEqual(["ellipse", "freedraw", "freedraw"]);
});

test("shows pages that something else added", async () => {
  const { vault, page, close } = await withNotebook(2);
  await stroke(page, 1, [100, 200], [300, 260]);
  await page.evaluate(() => window.folio.vault.addPage("Test.folio", null));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  // The page I was on moved down, and so did the window.
  await expect.poll(async () => (await shapes(page))[0]!.y).toBeGreaterThan(STEP);
  await stroke(page, 2, [100, 400], [300, 460]);
  await close();
  expect((await onDisk(vault)).map((page) => page.length)).toEqual([0, 2, 0]);
});

test("a long notebook opens where it was left", async () => {
  const { userData, page, close } = await withNotebook(50);
  await goTo(page, 37);
  const { scrollY } = await page.evaluate(() => window.__excalidraw.getAppState());
  await page.waitForTimeout(700);
  await close();
  const second = await launchApp({ userData });
  expect((await second.page.evaluate(() => window.__excalidraw.getAppState())).scrollY).toBeCloseTo(scrollY, 1);
  await second.close();
});

test("a damaged page comes back from its history, and the others open anyway", async () => {
  const { vault, userData, page, close } = await withNotebook(3);
  await goTo(page, 2);
  await stroke(page, 2, [150, 50], [350, 90]);
  await close();
  const again = await launchApp({ userData }); // opening it records it
  await expect.poll(() => shapes(again.page)).toHaveLength(1);
  await again.page.waitForTimeout(500);
  await again.close();
  const [first, second] = await pagesOnDisk(vault);
  const folder = join(vault, "Test.folio/pages");
  await writeFile(join(folder, `${second!.folio.id}.json`), "{");
  await writeFile(join(folder, `${first!.folio.id}.json`), JSON.stringify({ folio: first!.folio, elements: [null] }));
  const last = await launchApp({ userData });
  await expect.poll(async () => (await shapes(last.page)).map(({ type }) => type)).toEqual(["freedraw"]);
  await expect(last.page.getByRole("status", { name: "Recovered" })).toContainText("Page 2 was damaged");
  await last.close();
  expect((await readdir(folder)).filter((name) => name.includes(".damaged-")).length).toBeGreaterThan(0);
});

test("brings back an earlier version of the page in view", async () => {
  const { vault, page, close } = await withNotebook(2);
  await stroke(page, 1, [100, 200], [300, 260]);
  await goTo(page, 2);
  await stroke(page, 2, [150, 150], [350, 190]);
  await expect.poll(() => onDisk(vault)).toEqual([["freedraw"], ["freedraw"]]);
  await page.getByTestId("main-menu-trigger").click();
  await page.getByText("Version history").click();
  const dialog = page.getByRole("dialog", { name: "Version history" });
  await dialog.getByRole("option").last().click(); // the empty page it was at first
  await dialog.getByRole("button", { name: "Restore" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => onDisk(vault)).toEqual([["freedraw"], []]);
  await page.keyboard.press("Control+z");
  await close();
  expect(await onDisk(vault)).toEqual([["freedraw"], ["freedraw"]]);
});

/** Drops a file in the middle of the window. */
const drop = (page: Page, name: string, type: string, content: string | number[]) =>
  page.evaluate(
    ({ name, type, content }) => {
      const data = new DataTransfer();
      data.items.add(new File([typeof content === "string" ? content : new Uint8Array(content)], name, { type }));
      const { left, top, width, height } = document.querySelector("canvas.interactive")!.getBoundingClientRect();
      document.querySelector("canvas.interactive")!.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2, dataTransfer: data }));
    },
    { name, type, content },
  );
const drawing = (appState: object) => {
  const element = { id: "x", type: "rectangle", x: 9000, y: 9000, width: 80, height: 60, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0", roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };
  return JSON.stringify({ type: "excalidraw", version: 2, source: "x", elements: [element], appState, files: {} });
};
const types = async (page: Page) => (await shapes(page)).map(({ type }) => type).sort();

for (const [what, appState] of Object.entries({ "a white background": { viewBackgroundColor: "#ffffff" }, "a transparent background": { viewBackgroundColor: "transparent" }, "no background": {} }))
  test(`a dropped drawing with ${what} is added to the page, as one step to undo`, async () => {
    const { vault, page, close } = await withNotebook(3);
    await stroke(page, 1, [100, 200], [300, 260]);
    await stroke(page, 1, [100, 300], [300, 360]);
    await expect.poll(() => onDisk(vault)).toEqual([["freedraw", "freedraw"], [], []]);
    await drop(page, "a.excalidraw", "application/vnd.excalidraw+json", drawing(appState));
    await expect.poll(() => types(page)).toEqual(["freedraw", "freedraw", "rectangle"]);
    expect(await page.evaluate(() => window.__excalidraw.getAppState().viewBackgroundColor)).toBe("transparent");
    await page.keyboard.press("Control+z");
    await expect.poll(() => types(page)).toEqual(["freedraw", "freedraw"]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => types(page)).toEqual(["freedraw"]);
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => types(page)).toEqual(["freedraw", "freedraw", "rectangle"]);
    await close();
    expect((await onDisk(vault)).map((types) => types.sort())).toEqual([["freedraw", "freedraw", "rectangle"], [], []]);
  });

test("a dropped picture is still a picture, and one that holds a drawing adds the drawing", async () => {
  const { page, close } = await withNotebook(1);
  await stroke(page, 1, [100, 200], [300, 260]);
  const plain = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64")];
  await drop(page, "a.png", "image/png", plain);
  await expect.poll(() => types(page)).toEqual(["freedraw", "image"]);
  const { exported } = { exported: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' };
  await drop(page, "b.svg", "image/svg+xml", exported);
  await expect.poll(() => types(page)).toEqual(["freedraw", "image", "image"]);
  await drop(page, "broken.excalidraw", "", "{ not a drawing");
  await page.waitForTimeout(300);
  expect(await types(page)).toEqual(["freedraw", "image", "image"]);
  await close();
});
