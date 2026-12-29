import { expect, test, type Page } from "@playwright/test";
import { cp, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir } from "./app";

const item = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
const has = (path: string) => stat(path).then(() => true, () => false);

test("the first start asks for a folder", async () => {
  const userData = await tempDir();
  await writeFile(join(userData, "settings.json"), "{}");
  const { app, page, close } = await launchApp({ userData });
  const documents = await tempDir();
  await app.evaluate(({ app }, path) => app.setPath("documents", path), documents);
  await page.reload();
  await expect(page.getByText(join(documents, "FolioDraw"))).toBeVisible();
  await page.getByRole("button", { name: "Use this folder" }).click();
  await expect(page.getByRole("tree")).toBeVisible();
  expect(await has(join(documents, "FolioDraw"))).toBe(true);
  await close();
});

test("says so when the vault's folder is gone, and finds it again", async () => {
  const userData = await tempDir();
  const vault = join(await tempDir(), "Drive", "My vault");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault }));
  const { page, close } = await launchApp({ userData });
  await expect(page.getByRole("heading")).toHaveText("Your vault isn't there");
  await expect(page.getByText(vault)).toBeVisible();
  await mkdir(vault, { recursive: true });
  await page.getByRole("button", { name: "Look again" }).click();
  await expect(page.getByRole("tree")).toBeVisible();
  expect(await page.evaluate(() => window.folio.vault.root())).toBe(vault);
  await close();
});

test("another folder can be chosen", async () => {
  const userData = await tempDir();
  await writeFile(join(userData, "settings.json"), "{}");
  const { app, page, close } = await launchApp({ userData });
  const other = await tempDir();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, other);
  await page.getByRole("button", { name: "Choose another folder" }).click();
  await expect(page.getByRole("tree")).toBeVisible();
  expect(await page.evaluate(() => window.folio.vault.root())).toBe(other);
  await close();
});

test("creates, renames, moves and deletes", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, document: null });
  await page.getByRole("button", { name: "New folder" }).click();
  await page.keyboard.type("Physics");
  await page.keyboard.press("Enter");
  await expect(item(page, "Physics")).toBeVisible();

  await item(page, "Physics").click({ button: "right" });
  await page.getByRole("menuitem", { name: "New whiteboard" }).click();
  await page.keyboard.type("محاضرة ١");
  await page.keyboard.press("Enter");
  await expect(item(page, "محاضرة ١")).toHaveAttribute("aria-selected", "true");
  expect(await has(join(vault, "Physics/محاضرة ١.folio/document.json"))).toBe(true);
  await expect(page.locator("canvas.interactive")).toBeVisible();

  await item(page, "محاضرة ١").focus();
  await page.keyboard.press("F2");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Lecture 1");
  await page.keyboard.press("Enter");
  await expect(item(page, "Lecture 1")).toHaveAttribute("aria-selected", "true");
  expect(await readdir(join(vault, "Physics"))).toEqual(["Lecture 1.folio"]);

  await page.keyboard.press("ControlOrMeta+n");
  await page.keyboard.type("Loose");
  await page.keyboard.press("Enter");
  await expect(item(page, "Loose")).toBeVisible();
  await item(page, "Loose").dragTo(item(page, "Physics"));
  await expect.poll(() => has(join(vault, "Physics/Loose.folio"))).toBe(true);

  await item(page, "Loose").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to" }).click();
  await page.getByRole("option", { name: "Top level" }).click();
  await expect.poll(() => has(join(vault, "Loose.folio"))).toBe(true);

  await item(page, "Loose").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(item(page, "Loose")).toBeHidden();
  expect(await has(join(vault, "Loose.folio"))).toBe(false);
  await expect(page.locator("[data-screen=empty]")).toBeVisible();
  await close();
});

test("a bad name shows why and keeps the text", async () => {
  const { page, close } = await launchApp({ document: null });
  await page.keyboard.press("ControlOrMeta+n");
  await page.keyboard.type("a:b");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("A name can't contain :");
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("a:b");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Name" })).toBeHidden();
  await close();
});

test("quick open searches and lists recent documents", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, document: null });
  await page.evaluate(async () => {
    for (const name of ["Chemistry", "Physics", "Biology"]) await window.folio.vault.createDocument("", name);
  });
  await page.reload();
  await item(page, "Chemistry").click();
  await item(page, "Biology").click();
  await page.keyboard.press("ControlOrMeta+p");
  await expect(page.getByRole("option")).toHaveText(["Biology", "Chemistry", "Physics"]);
  await page.keyboard.type("phy");
  await expect(page.getByRole("option")).toHaveText(["Physics"]);
  await page.keyboard.press("Enter");
  await expect(item(page, "Physics")).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(item(page, "Physics")).toHaveAttribute("aria-selected", "true");
  await close();
});

test("shows a document copied in from outside", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await mkdir(join(vault, "Shared"));
  await cp(join(vault, "Test.folio"), join(vault, "Shared/Copied.folio"), { recursive: true });
  await expect(item(page, "Shared")).toBeVisible({ timeout: 2000 });
  await item(page, "Shared").click();
  await expect(item(page, "Copied")).toBeVisible();
  await close();
});

test("keys in the sidebar don't touch the drawing", async () => {
  const { page, close } = await launchApp();
  await page.keyboard.press("r");
  await page.mouse.move(700, 300);
  await page.mouse.down();
  await page.mouse.move(900, 420, { steps: 5 });
  await page.mouse.up();
  await item(page, "Test").focus();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => [e.type, Math.round(e.y)]))).toEqual([["rectangle", expect.any(Number)]]);
  await close();
});
