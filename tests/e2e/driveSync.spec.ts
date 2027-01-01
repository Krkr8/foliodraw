import { expect, test, type Page } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FakeGoogle } from "../unit/sync/google";
import { launchApp, tempDir, type LaunchedApp } from "./app";
import { drawRectangle } from "./draw";

/** What a computer without a keyring looks like. The tests must not touch the real one. */
const args = process.platform === "linux" ? ["--password-store=basic"] : [];

let google: FakeGoogle;
test.beforeEach(async () => void (google = await FakeGoogle.start()));
test.afterEach(() => google.close());

/** A computer whose browser agrees to everything at once, or does nothing. */
async function computer(options: Parameters<typeof launchApp>[0] = {}, agrees = true) {
  const one = await launchApp({ ...options, args, env: { FOLIODRAW_GOOGLE: JSON.stringify(google.endpoints) } });
  await browser(one, agrees);
  return one;
}
const browser = ({ app }: LaunchedApp, agrees: boolean) =>
  app.evaluate(({ shell }, agrees) => void (shell.openExternal = async (url) => void (agrees && (await fetch(url)))), agrees);
const settings = async (page: Page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  return page.getByRole("dialog", { name: "Settings" });
};
const turnOn = async (page: Page) => {
  const dialog = await settings(page);
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await dialog.getByRole("button", { name: "Start syncing" }).click();
  await expect(dialog.getByText("Up to date")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
};
const inTree = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
const count = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().length);

test("keeps two computers the same through Google Drive", async () => {
  const [first, second] = [await computer(), await computer({ document: "Other" })];
  let dialog = await settings(first.page);
  await expect(dialog.getByRole("radio", { name: "Off" })).toBeChecked();
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await expect(dialog.getByText("Your document will be copied into your Google Drive")).toBeVisible();
  // The user hears about it if the sign-in can't be kept safe here.
  await expect(dialog.getByText("saved without encryption")).toHaveCount(process.platform === "linux" ? 1 : 0);
  expect([...google.files.values()]).toEqual([]);
  await dialog.getByRole("button", { name: "Start syncing" }).click();
  await expect(dialog.getByText("Up to date")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  dialog = await settings(second.page);
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await expect(dialog.getByText("1 document from another computer in your Google Drive")).toBeVisible();
  await dialog.getByRole("button", { name: "Start syncing" }).click();
  await expect(dialog.getByText("Up to date")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(inTree(first.page, "Other")).toBeVisible();
  await inTree(second.page, "Test").click();
  await drawRectangle(first.page, 500, 300);
  await expect.poll(() => count(second.page)).toBe(1);
  await Promise.all([first.close(), second.close()]);
});

test("stays signed in after a restart, keeps the sign-in to itself, and forgets it when it's turned off", async () => {
  const [userData, vault] = [await tempDir(), await tempDir()];
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault }));
  let one = await computer({ userData });
  await turnOn(one.page);
  await one.close();
  const [token] = [...google.tokens];
  for (const folder of [userData, vault])
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
      if (entry.isFile() && !(process.platform === "linux" && entry.name === "google.json")) expect((await readFile(join(entry.parentPath, entry.name)).catch(() => "")).includes(token!), entry.name).toBe(false);

  one = await computer({ userData });
  await expect(one.page.getByRole("button", { name: "Sync: Up to date" })).toBeVisible();
  const dialog = await settings(one.page);
  await dialog.getByRole("radio", { name: "Off" }).click();
  await expect(one.page.getByRole("button", { name: /^Sync:/ })).toHaveCount(0);
  await expect.poll(() => readdir(userData)).not.toContain("google.json");
  await one.close();
});

test("says when Google wants the user to sign in again, and goes on after that", async () => {
  const one = await computer();
  await turnOn(one.page);
  google.tokens.clear();
  google.expire();
  await expect(one.page.getByRole("button", { name: /^Sync: .*Sign in again/ })).toBeVisible();
  await drawRectangle(one.page, 500, 300);
  await one.page.waitForTimeout(1500);
  const before = google.versions();
  const dialog = await settings(one.page);
  await dialog.getByRole("button", { name: "Sign in again" }).click();
  await expect(dialog.getByText("They are the same ones as in your vault").or(dialog.getByText("It will be added to your vault"))).toBeVisible();
  await dialog.getByRole("button", { name: "Start syncing" }).click();
  await expect(dialog.getByText("Up to date")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sign in again" })).toHaveCount(0);
  await expect.poll(() => google.versions()).not.toEqual(before);
  await one.close();
});

test("lets the user change their mind while the browser is open", async () => {
  const one = await computer({}, false);
  const dialog = await settings(one.page);
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await expect(dialog.getByText("Go on in your browser")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog.getByRole("radio", { name: "Off" })).toBeChecked();
  await one.page.waitForTimeout(300); // a complaint would come a moment later
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  // The second try isn't disturbed by the first one.
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await browser(one, true);
  await dialog.getByRole("radio", { name: "Off" }).click();
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await expect(dialog.getByRole("button", { name: "Start syncing" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect([...google.files.values()]).toEqual([]);
  google.answer = { error: "access_denied" };
  await dialog.getByRole("radio", { name: "Google Drive" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/didn't allow/);
  await expect(dialog.getByRole("radio", { name: "Off" })).toBeChecked();
  await one.close();
});

test("isn't offered by a copy of FolioDraw that Google doesn't know", async () => {
  google = Object.create(google, { endpoints: { value: { ...google.endpoints, clientId: "" } } });
  const one = await computer();
  const dialog = await settings(one.page);
  await expect(dialog.getByRole("radio", { name: "A folder" })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "Google Drive" })).toHaveCount(0);
  await one.close();
});
