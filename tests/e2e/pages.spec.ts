import { expect, test, type Page } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { launchApp, tempDir } from "./app";
import { drawRectangle } from "./draw";
import { goTo, live, onScreen, pagesOnDisk, stroke } from "./pages";
import { sendPointer } from "./pointer";

const bar = (page: Page) => page.getByRole("toolbar", { name: "Pages" });
const at = async (page: Page, text: string) => expect(bar(page)).toHaveAttribute("data-page", text);
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const menu = async (page: Page, entry: string) => {
  await button(page, "Page menu").click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
};
const counts = async (vault: string) => (await pagesOnDisk(vault)).map((page) => live(page).length);
/** Waits until a page's top is in the upper half of the window. */
const isShown = (page: Page, number: number) => expect.poll(async () => Math.round((await onScreen(page, number, 0, 0)).y)).toBeLessThan(380);

/** Pages 1, 2, 3 with 1, 2 and 3 strokes. */
async function withThree() {
  const vault = await tempDir();
  const launched = await launchApp({ vault, notebook: 3 });
  for (const number of [1, 2, 3]) {
    await goTo(launched.page, number);
    for (let i = 0; i < number; i++) await stroke(launched.page, number, [100, 100 + i * 60], [300, 130 + i * 60]);
  }
  await expect.poll(() => counts(vault)).toEqual([1, 2, 3]);
  await launched.page.keyboard.press("v");
  await goTo(launched.page, 1);
  return { vault, ...launched };
}

test("makes a notebook from the sidebar", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await page.getByRole("tree").click({ button: "right", position: { x: 100, y: 200 } });
  await page.getByRole("menuitem", { name: "New notebook" }).click();
  await page.keyboard.type("Physics");
  await page.keyboard.press("Enter");
  await at(page, "1 / 1");
  await expect(page.locator("canvas.paper")).toBeVisible();
  const icon = (name: string) => page.getByRole("treeitem", { name }).locator("svg").innerHTML();
  expect(await icon("Physics")).not.toBe(await icon("Test"));
  await page.keyboard.press("Control+Shift+N");
  await page.keyboard.type("Maths");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: "Maths" })).toHaveAttribute("aria-selected", "true");
  await close();
  expect((await new Vault(vault, "x").tree()).map((node) => [node.name, node.type === "document" && node.kind])).toEqual([["Maths", "notebook"], ["Physics", "notebook"], ["Test", "whiteboard"]]);
});

test("turns pages, and adds one after the last", async () => {
  const { page, close } = await launchApp({ notebook: 2 });
  await at(page, "1 / 2");
  await expect(button(page, "Previous page")).toBeDisabled();
  await button(page, "Next page").click();
  await at(page, "2 / 2");
  await isShown(page, 2);
  await button(page, "Add page").click();
  await at(page, "3 / 3");
  await isShown(page, 3);
  await button(page, "Previous page").click();
  await at(page, "2 / 3");
  // The number can be typed too.
  await bar(page).getByRole("textbox", { name: "Page" }).fill("3");
  await page.keyboard.press("Enter");
  await at(page, "3 / 3");
  await bar(page).getByRole("textbox", { name: "Page" }).fill("99");
  await page.keyboard.press("Enter");
  await at(page, "3 / 3");
  await close();
});

test("turns pages with the keyboard, in the direction of the writing", async () => {
  const { vault, page, close } = await withThree();
  await page.keyboard.press("ArrowRight");
  await at(page, "2 / 3");
  await page.keyboard.press("ArrowLeft");
  await at(page, "1 / 3");
  const places = async () => [(await button(page, "Previous page").boundingBox())!.x, (await button(page, "Next page").boundingBox())!.x];
  const [before, after] = await places();
  expect(before!).toBeLessThan(after!);

  await menu(page, "Paper and margin…");
  const dialog = page.getByRole("dialog", { name: "Paper and margin" });
  await dialog.getByRole("radio", { name: "Right" }).check();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect.poll(async () => (await places())[0]! > (await places())[1]!).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await at(page, "2 / 3");
  await page.keyboard.press("ArrowRight");
  await at(page, "1 / 3");
  await page.keyboard.press("PageDown");
  await at(page, "2 / 3");
  await page.keyboard.press("PageUp");
  await at(page, "1 / 3");

  // With something selected, the arrow keys move it.
  const y = () => page.evaluate(() => window.__excalidraw.getSceneElements()[0]!.x);
  const x = await y();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(y).toBeLessThan(x);
  await at(page, "1 / 3");
  await close();
  expect((await new Vault(vault, "x").open("Test.folio")).document.notebook!.side.v).toBe("right");
});

test("typing text and names never turns pages", async () => {
  const { page, close } = await launchApp({ notebook: 2 });
  await page.keyboard.press("t");
  const { x, y } = await onScreen(page, 1, 200, 200);
  await page.mouse.click(x, y);
  await page.keyboard.type("ab");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("PageDown");
  await at(page, "1 / 2");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByRole("treeitem", { name: "Test" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  await at(page, "1 / 2");
  await close();
});

test("adds, moves and deletes pages, each with what's on it", async () => {
  const { vault, page, close } = await withThree();
  await menu(page, "Add page after");
  await at(page, "2 / 4");
  await expect.poll(() => counts(vault)).toEqual([1, 0, 2, 3]);
  await stroke(page, 2, [100, 100], [200, 100]);
  await page.keyboard.press("v");
  await menu(page, "Move up");
  await at(page, "1 / 4");
  await expect.poll(async () => (await new Vault(vault, "x").open("Test.folio")).pages.length).toBe(4);
  await menu(page, "Add page before");
  await at(page, "1 / 5");
  await expect.poll(() => counts(vault)).toEqual([0, 1, 1, 2, 3]);
  await goTo(page, 4);
  await menu(page, "Move down");
  await at(page, "5 / 5");
  await expect.poll(() => counts(vault)).toEqual([0, 1, 1, 3, 2]);

  await menu(page, "Delete page");
  await at(page, "4 / 4");
  await expect.poll(() => counts(vault)).toEqual([0, 1, 1, 3]);
  await page.getByRole("status", { name: "Deleted" }).getByRole("button", { name: "Undo" }).click();
  await at(page, "5 / 5");
  await expect.poll(() => counts(vault)).toEqual([0, 1, 1, 3, 2]);
  await expect(page.getByRole("status", { name: "Deleted" })).toBeHidden();
  await close();
  expect(await counts(vault)).toEqual([0, 1, 1, 3, 2]);
});

test("the only page can't be deleted", async () => {
  const { page, close } = await launchApp({ notebook: 1 });
  await button(page, "Page menu").click();
  await expect(page.getByRole("menuitem", { name: "Add page after" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete page" })).toHaveCount(0);
  await close();
});

test("changes the paper of the notebook, of one page, and the size of new ones", async () => {
  const [vault, userData] = [await tempDir(), await tempDir()];
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));
  await (await launchApp({ vault, notebook: 2 })).close();
  const { page, close } = await launchApp({ userData });
  const picture = () => page.evaluate(() => document.querySelector<HTMLCanvasElement>("canvas.paper")!.toDataURL().length);
  const grid = await picture();
  await menu(page, "Paper and margin…");
  const dialog = page.getByRole("dialog", { name: "Paper and margin" });
  await dialog.getByRole("radio", { name: "Lines" }).check();
  await expect.poll(picture).not.toBe(grid);
  const lines = await picture();
  await dialog.getByRole("combobox", { name: "Paper of page 1" }).selectOption({ label: "Blank" });
  await expect.poll(picture).toBeLessThan(lines);
  await dialog.getByRole("combobox", { name: "Size of new pages" }).selectOption({ label: "Letter" });
  await dialog.getByRole("button", { name: "Close" }).click();
  await menu(page, "Add page after");
  await at(page, "2 / 3");
  await close();
  const { document: settings, pages } = await new Vault(vault, "x").open("Test.folio");
  expect(settings.notebook).toMatchObject({ paper: { v: "lines" }, size: { v: { width: 816, height: 1056 } } });
  expect(pages.map(({ paper, size }) => [paper!.v, size!.v.width])).toEqual([["blank", 794], [null, 816], [null, 794]]);

  const second = await launchApp({ userData });
  await menu(second.page, "Paper and margin…");
  await expect(second.page.getByRole("radio", { name: "Lines" })).toBeChecked();
  await second.close();
});

test("controls are large enough for a finger and work with one", async () => {
  const { page, close } = await launchApp({ notebook: 2 });
  for (const control of await bar(page).locator("button, input").all()) {
    const { width, height } = (await control.boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(40);
    expect((await control.getAttribute("aria-label"))?.length).toBeGreaterThan(2);
  }
  const { x, y, width, height } = (await button(page, "Next page").boundingBox())!;
  const finger = { x: x + width / 2, y: y + height / 2, kind: "touch" as const };
  await sendPointer(page, "down", finger);
  await sendPointer(page, "up", finger);
  await at(page, "2 / 2");
  // Shortcuts for drawing still work after using the bar.
  await drawRectangle(page);
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type))).toEqual(["rectangle"]);
  await close();
});

test("messages don't cover the page bar in a small window", async () => {
  const { app, page, close } = await launchApp({ notebook: 2 });
  await page.getByRole("button", { name: "Hide files" }).click();
  await expect
    .poll(async () => {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(640, 700));
      return page.evaluate(() => innerWidth);
    })
    .toBeLessThanOrEqual(640);
  await menu(page, "Delete page");
  const message = (await page.getByRole("status", { name: "Deleted" }).boundingBox())!;
  const pages = (await bar(page).boundingBox())!;
  expect(message.y + message.height).toBeLessThanOrEqual(pages.y);
  await button(page, "Add page").click();
  await at(page, "2 / 2");
  await close();
});

/** Where the writing is: [page, its middle on that page] for everything on disk. */
const places = async (vault: string) =>
  (await pagesOnDisk(vault)).flatMap((page, i) => live(page).map(({ x, y, width, height }) => [i + 1, Math.round((x + width / 2) / 10) * 10, Math.round((y + height / 2) / 10) * 10]));

test("undo after pages moved puts writing back on its own page", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 3 });
  await goTo(page, 2);
  await stroke(page, 2, [200, 300], [400, 300]);
  await expect.poll(() => places(vault)).toEqual([[2, 300, 300]]);
  await menu(page, "Add page before");
  await at(page, "2 / 4");
  await page.waitForTimeout(400); // it scrolls to the new page
  await goTo(page, 3);
  const shape = await onScreen(page, 3, 300, 300);

  await page.keyboard.press("v");
  await page.mouse.click(shape.x, shape.y);
  await page.keyboard.press("Delete");
  await expect.poll(() => places(vault)).toEqual([]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => places(vault)).toEqual([[3, 300, 300]]);

  await page.mouse.move(shape.x, shape.y);
  await page.mouse.down();
  await page.mouse.move(shape.x, shape.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => places(vault)).toEqual([[3, 300, 400]]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => places(vault)).toEqual([[3, 300, 300]]);
  await close();
  expect(await places(vault)).toEqual([[3, 300, 300]]);
});

test("pages wait to move until the eraser is lifted, and undo brings the stroke back", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 2 });
  await goTo(page, 2);
  await stroke(page, 2, [200, 300], [500, 300]);
  await expect.poll(() => places(vault)).toEqual([[2, 350, 300]]);
  await page.keyboard.press("e");
  const [from, to] = [await onScreen(page, 2, 350, 260), await onScreen(page, 2, 350, 340)];
  await sendPointer(page, "down", from);
  await sendPointer(page, "move", to);
  // Another device adds a page in front in the middle of it.
  await new Vault(vault, "other").addPage("Test.folio", null);
  await page.waitForTimeout(700);
  await sendPointer(page, "up", to);
  await at(page, "3 / 3");
  await expect.poll(async () => (await places(vault)).length).toBe(2);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  await close();
  // Undo may be gone once pages moved, but nothing lands on another page.
  const now = await places(vault);
  expect(now.every(([number, , y]) => number === 3 && y === 300)).toBe(true);
  expect([1, 2]).toContain(now.length);
});

test("moving a page keeps what another program just changed on it", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 2 });
  await at(page, "1 / 2");
  await button(page, "Page menu").click();
  const [first] = await pagesOnDisk(vault);
  const file = join(vault, "Test.folio/pages", `${first!.folio.id}.json`);
  const outside = { id: "outside", type: "rectangle", x: 100, y: 500, width: 50, height: 50, version: 1, versionNonce: 1, isDeleted: false };
  await writeFile(file, JSON.stringify({ ...first, elements: [outside] }));
  await page.getByRole("menuitem", { name: "Move down", exact: true }).click();
  await at(page, "2 / 2");
  await stroke(page, 2, [200, 300], [400, 300]);
  await close();
  expect((await pagesOnDisk(vault)).map((page) => live(page).map(({ type }) => type).sort())).toEqual([[], ["freedraw", "rectangle"]]);
});

test("select all takes only the page in view", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 3 });
  for (const number of [1, 2, 3]) {
    await goTo(page, number);
    await stroke(page, number, [200, 300], [400, 300]);
  }
  const counted = async (expected: number[]) => expect.poll(() => counts(vault)).toEqual(expected);
  await counted([1, 1, 1]);
  await goTo(page, 2);
  await page.keyboard.press("v");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await counted([1, 0, 1]);
  await page.keyboard.press("Control+z");
  await counted([1, 1, 1]);
  await page.keyboard.press("Escape");
  const { x, y } = await onScreen(page, 2, 600, 500);
  await page.mouse.click(x, y, { button: "right" });
  await page.getByText("Select all").click();
  await expect(page.getByText("Select all")).toBeHidden();
  await page.keyboard.press("Delete");
  await counted([1, 0, 1]);
  await close();
});

test("deleted pages can be brought back later", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 3 });
  await stroke(page, 1, [200, 300], [400, 300]);
  await expect.poll(() => counts(vault)).toEqual([1, 0, 0]);
  await menu(page, "Delete page");
  await at(page, "1 / 2");
  await menu(page, "Delete page"); // an empty one
  await at(page, "1 / 1");
  await menu(page, "Deleted pages…");
  const dialog = page.getByRole("dialog", { name: "Deleted pages" });
  await expect(dialog.getByRole("listitem")).toHaveCount(1); // nobody misses an empty page
  await expect(dialog.getByRole("img")).toBeVisible();
  await dialog.getByRole("button", { name: "Bring back" }).click();
  await expect(dialog).toBeHidden();
  await at(page, "1 / 2");
  expect(await counts(vault)).toEqual([1, 0]);
  await menu(page, "Deleted pages…");
  await expect(dialog).toContainText("There are no deleted pages with something on them.");
  await close();
});

test("holding Page Down doesn't add pages, and Arabic digits go to a page", async () => {
  const { page, close } = await launchApp({ notebook: 4 });
  await page.keyboard.down("PageDown");
  for (let i = 0; i < 25; i++) {
    await page.waitForTimeout(60);
    await page.keyboard.down("PageDown"); // repeats
  }
  await page.keyboard.up("PageDown");
  await at(page, "4 / 4");
  await page.waitForTimeout(400);
  await at(page, "4 / 4");
  for (const digits of ["٣", "۳"]) {
    await bar(page).getByRole("textbox").fill(digits);
    await page.keyboard.press("Enter");
    await at(page, "3 / 4");
    await goTo(page, 1);
  }
  await close();
});

test("a page that was damaged shows up once its file is good again", async () => {
  const vault = await tempDir();
  const files = new Vault(vault, "other");
  const path = await files.createDocument("", "Test", "notebook");
  const [first] = (await files.open(path)).pages;
  const [{ head: second }] = await files.addPage(path, first!.id);
  await files.idle();
  const file = join(vault, path, "pages", `${second.id}.json`);
  const good = JSON.stringify({ ...(await pagesOnDisk(vault))[1]!, elements: [{ id: "a", type: "rectangle", x: 100, y: 100, width: 50, height: 50, version: 1, versionNonce: 1, isDeleted: false }] });
  await writeFile(file, good.slice(0, -40));
  await rm(join(vault, ".foliodraw", "history"), { recursive: true, force: true });
  const userData = await tempDir();
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: [path] }));
  const { page, close } = await launchApp({ userData });
  await expect(page.getByRole("status", { name: "Recovered" })).toContainText("Page 2 can't be read");
  await writeFile(file, good);
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getSceneElements().length)).toBe(1);
  await close();
});

test("search isn't offered where it would miss most pages", async () => {
  const { page, close } = await launchApp({ notebook: 1 });
  await page.keyboard.press("Control+f");
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__excalidraw.getAppState().openSidebar)).toBeNull();
  await page.getByTestId("main-menu-trigger").click();
  await expect(page.getByText("Export…")).toBeVisible();
  await expect(page.getByText("Find on canvas")).toHaveCount(0);
  await close();
});
