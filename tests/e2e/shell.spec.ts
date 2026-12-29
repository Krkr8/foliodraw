import { spawn } from "node:child_process";
import { expect, test } from "@playwright/test";
import electron from "electron";
import { launchApp, tempDir } from "./app";

test("draws on Excalidraw without internet", async () => {
  const { page, close } = await launchApp();
  const outside: string[] = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) outside.push(r.url());
  });
  await page.keyboard.press("r");
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(700, 420, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type))).toEqual(["rectangle"]);
  expect(await page.evaluate(() => document.fonts.load("20px Excalifont").then((f) => f.length))).toBeGreaterThan(0);
  expect(outside).toEqual([]);
  await close();
});

test("the page can't reach Node", async () => {
  const { page, close } = await launchApp();
  expect(await page.evaluate(() => typeof (window as any).require)).toBe("undefined");
  expect(await page.evaluate(() => typeof (window as any).process)).toBe("undefined");
  await close();
});

test("remembers the window size", async () => {
  const userData = await tempDir();
  const first = await launchApp({ userData });
  // Just after a window appears, the desktop may still put its first size back.
  const resize = async () => {
    const size = () => first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize());
    await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 700));
    await first.page.waitForTimeout(300);
    return size();
  };
  await expect.poll(resize).toEqual([1000, 700]);
  await first.close();
  const second = await launchApp({ userData });
  expect(await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([1000, 700]);
  await second.close();
});

test("a second start gives way to the running app", async () => {
  const userData = await tempDir();
  const first = await launchApp({ userData });
  const second = spawn(electron as unknown as string, ["."], {
    env: { ...process.env, FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: userData },
    stdio: "ignore",
  });
  const code = await new Promise((done) => second.once("exit", done));
  expect(code).toBe(0);
  expect(await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await first.close();
});
