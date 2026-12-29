import { expect, test, type Page } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchApp, tempDir } from "./app";
import { hostname } from "node:os";

export async function drawRectangle(page: Page, x = 600, y = 300) {
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 80, { steps: 4 });
  await page.mouse.up();
}
const shapes = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type));
const pageFile = async (vault: string, name = "Test") => {
  const folder = join(vault, `${name}.folio/pages`);
  return join(folder, (await readdir(folder)).find((file) => file.endsWith(".json"))!);
};
const saved = async (vault: string, name?: string) => JSON.parse(await readFile(await pageFile(vault, name), "utf8"));
/** Starts again with the same data. */
const setup = async () => {
  const [userData, vault] = [await tempDir(), await tempDir()];
  const first = await launchApp({ vault });
  await first.close();
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));
  return { userData, vault };
};

test("keeps a drawing when the window closes at once", async () => {
  const { userData, vault } = await setup();
  const first = await launchApp({ userData });
  await drawRectangle(first.page);
  await first.close();
  expect((await saved(vault)).elements).toHaveLength(1);
  const second = await launchApp({ userData });
  expect(await shapes(second.page)).toEqual(["rectangle"]);
  await second.close();
});

test("keeps a drawing when the app is killed", async () => {
  const { userData } = await setup();
  const first = await launchApp({ userData });
  await drawRectangle(first.page);
  await first.page.waitForTimeout(1500);
  first.app.process().kill("SIGKILL");
  await first.app.waitForEvent("close").catch(() => {});
  const second = await launchApp({ userData });
  expect(await shapes(second.page)).toEqual(["rectangle"]);
  await second.close();
});

test("keeps deleted shapes, marked as deleted", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await drawRectangle(page);
  await page.keyboard.press("Delete");
  await close();
  expect((await saved(vault)).elements).toMatchObject([{ type: "rectangle", isDeleted: true }]);
});

test("keeps images", async () => {
  const { userData, vault } = await setup();
  const first = await launchApp({ userData });
  await first.page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/png"));
    const data = new DataTransfer();
    data.items.add(new File([blob], "a.png", { type: "image/png" }));
    const target = document.querySelector("canvas.interactive")!;
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: 700, clientY: 400, dataTransfer: data }));
  });
  await expect.poll(() => shapes(first.page)).toEqual(["image"]);
  await expect.poll(async () => (await readdir(join(vault, "Test.folio/assets"))).length).toBe(1);
  await first.close();
  expect(JSON.stringify(await saved(vault))).not.toContain("base64");
  const second = await launchApp({ userData });
  await expect.poll(() => second.page.evaluate(() => Object.values(window.__excalidraw.getFiles()).map((f) => f.dataURL.slice(0, 22)))).toEqual(["data:image/png;base64,"]);
  await second.close();
});

test("saves when switching to another whiteboard", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await page.evaluate(() => window.folio.vault.createDocument("", "Other"));
  await page.reload();
  await page.waitForFunction(() => window.__excalidraw);
  await drawRectangle(page);
  await page.getByRole("treeitem", { name: "Other" }).click();
  await expect.poll(async () => (await saved(vault)).elements.length).toBe(1);
  await expect.poll(() => shapes(page)).toEqual([]);
  await page.getByRole("treeitem", { name: "Test" }).click();
  await expect.poll(() => shapes(page)).toEqual(["rectangle"]);
  await close();
});

test("a rename right after drawing loses nothing and keeps undo", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await drawRectangle(page);
  await page.getByRole("treeitem", { name: "Test" }).focus();
  await page.keyboard.press("F2");
  await page.keyboard.type("Renamed");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: "Renamed" })).toBeVisible();
  expect((await saved(vault, "Renamed")).elements).toHaveLength(1);
  await drawRectangle(page, 800, 500);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await shapes(page)).toEqual([]);
  await close();
  expect((await saved(vault, "Renamed")).elements.filter((e: { isDeleted: boolean }) => !e.isDeleted)).toHaveLength(0);
});

test("combines changes made outside with the open drawing", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault });
  await drawRectangle(page);
  await expect.poll(async () => (await saved(vault)).elements.length).toBe(1);
  const file = await saved(vault);
  const [mine] = file.elements;
  file.elements = [mine, { ...mine, id: "from-outside", type: "ellipse", x: mine.x + 200, index: "a5", version: 1, versionNonce: 1 }];
  await writeFile(await pageFile(vault), JSON.stringify(file));
  await expect.poll(() => shapes(page), { timeout: 4000 }).toEqual(["rectangle", "ellipse"]);
  await drawRectangle(page, 700, 520);
  await close();
  expect((await saved(vault)).elements).toHaveLength(3);
});

test("tells when saving fails, and asks before quitting without it", async () => {
  const vault = await tempDir();
  const { app, page } = await launchApp({ vault });
  await app.evaluate(({ dialog, ipcMain }) => {
    ipcMain.removeHandler("vault:writePage");
    ipcMain.handle("vault:writePage", () => ({ error: "disk full" }));
    (globalThis as any).asked = 0;
    dialog.showMessageBox = (async () => {
      (globalThis as any).asked++;
      return { response: (globalThis as any).asked === 1 ? 0 : 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  await drawRectangle(page);
  await expect(page.getByRole("alert")).toContainText("Couldn't save");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => app.evaluate(() => (globalThis as any).asked), { timeout: 8000 }).toBe(1);
  expect(await shapes(page)).toEqual(["rectangle"]); // "Keep open" keeps the window
  const closed = app.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await closed;
});

test("scrolls smoothly over 1,000 strokes", async () => {
  test.skip(process.platform !== "linux" || hostname() !== "Potato", "measured on the maintainer's laptop only");
  const { page, close } = await launchApp();
  await drawRectangle(page);
  const median = await page.evaluate(async () => {
    const api = window.__excalidraw;
    const [base] = api.getSceneElements();
    const strokes = Array.from({ length: 1000 }, (_, i) => ({
      ...base,
      id: `s${i}`,
      type: "freedraw",
      x: 20 + (i % 30) * 30,
      y: 20 + Math.floor(i / 30) * 20,
      width: 32,
      height: 16,
      index: null,
      points: Array.from({ length: 40 }, (_, k) => [k * 0.8, 8 * Math.sin(k / 3 + i)]),
      pressures: Array.from({ length: 40 }, () => 0.5),
      simulatePressure: false,
      strokeWidth: 1,
      lastCommittedPoint: null,
    }));
    api.updateScene({ elements: strokes as any, appState: { scrollX: 0, scrollY: 0 } });
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    for (let i = 0; i < 10; i++) await frame();
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const start = performance.now();
      api.updateScene({ appState: { scrollX: -i * 2, scrollY: -i } });
      await frame();
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[30]!;
  });
  console.log(`median frame: ${median.toFixed(1)} ms`);
  expect(median).toBeLessThanOrEqual(20);
  await close();
});
