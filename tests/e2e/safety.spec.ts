import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { launchApp, tempDir } from "./app";
import { drawRectangle } from "./draw";
import { sendPointer } from "./pointer";

const item = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
const shapes = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type));
const folderOf = (vault: string, name: string) => join(vault, `${name}.folio/pages`);
const pageFile = async (vault: string, name: string) => join(folderOf(vault, name), (await readdir(folderOf(vault, name))).find((file) => /^[\w-]+\.json$/.test(file))!);
const saved = async (vault: string, name: string) =>
  (JSON.parse(await readFile(await pageFile(vault, name), "utf8")).elements as { type: string; isDeleted: boolean }[]).filter((e) => !e.isDeleted).map((e) => e.type);

/** A vault with "Test" open and "Other" next to it. */
async function withTwo() {
  const [vault, userData] = [await tempDir(), await tempDir()];
  const files = new Vault(vault, "test-device");
  await files.createDocument("", "Other");
  const path = await files.createDocument("", "Test");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: [path] }));
  return { vault, userData, ...(await launchApp({ userData })) };
}
const tap = async (page: Page, name: string) => {
  const { x, y, width, height } = (await item(page, name).boundingBox())!;
  const at = { x: x + width / 2, y: y + height / 2, kind: "touch" as const };
  await sendPointer(page, "down", at);
  await sendPointer(page, "up", at);
};
const isOpen = (page: Page, name: string) => expect(item(page, name)).toHaveAttribute("aria-selected", "true");

/** Every save fails until the returned function is called. Answers "Close without saving". */
async function breakSaving(app: ElectronApplication) {
  await app.evaluate(({ dialog, ipcMain }) => {
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, unknown>;
    const real = handlers.get("vault:writePage");
    (globalThis as any).asked = 0;
    (globalThis as any).repair = () => handlers.set("vault:writePage", real);
    handlers.set("vault:writePage", () => ({ error: "disk full" }));
    dialog.showMessageBox = (async () => ((globalThis as any).asked++, { response: 1, checkboxChecked: false })) as never;
  });
  return () => app.evaluate(() => (globalThis as any).repair());
}

test("naming a new whiteboard and tapping another keeps drawings apart", async () => {
  const { vault, page, close } = await withTwo();
  await page.keyboard.press("Control+n");
  await page.keyboard.type("Fresh");
  await tap(page, "Other");
  await expect(item(page, "Fresh")).toBeVisible();
  await isOpen(page, "Other");
  await page.waitForTimeout(300);
  await drawRectangle(page);
  await close();
  expect(await saved(vault, "Other")).toEqual(["rectangle"]);
  expect(await saved(vault, "Fresh")).toEqual([]);
  expect(await readdir(folderOf(vault, "Fresh"))).toHaveLength(1);
});

test("renaming the open whiteboard and tapping another keeps drawings apart", async () => {
  const { vault, page, close } = await withTwo();
  await drawRectangle(page);
  await item(page, "Test").focus();
  await page.keyboard.press("F2");
  await page.keyboard.type("Renamed");
  await tap(page, "Other");
  await expect(item(page, "Renamed")).toBeVisible();
  await isOpen(page, "Other");
  await page.waitForTimeout(300);
  await drawRectangle(page, 700, 500);
  await drawRectangle(page, 900, 500);
  await close();
  expect(await saved(vault, "Renamed")).toEqual(["rectangle"]);
  expect(await saved(vault, "Other")).toEqual(["rectangle", "rectangle"]);
});

test("a new image survives switching at once", async () => {
  const { vault, page, close } = await withTwo();
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/png"));
    const data = new DataTransfer();
    data.items.add(new File([blob], "a.png", { type: "image/png" }));
    document.querySelector("canvas.interactive")!.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: 700, clientY: 400, dataTransfer: data }));
  });
  await expect.poll(() => shapes(page)).toEqual(["image"]);
  await expect.poll(() => page.evaluate(() => Object.keys(window.__excalidraw.getFiles()).length)).toBe(1);
  await item(page, "Other").click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await expect.poll(async () => (await readdir(join(vault, "Test.folio/assets"))).length).toBe(1);
  await item(page, "Test").click();
  await expect.poll(() => page.evaluate(() => Object.keys(window.__excalidraw.getFiles()).length)).toBe(1);
  await close();
});

test("an image that can't be saved doesn't stop the rest", async () => {
  const { vault, page, close } = await withTwo();
  await page.evaluate(() => {
    const base = { x: 600, y: 300, width: 50, height: 50, type: "image", status: "saved", version: 1, versionNonce: 1, isDeleted: false, seed: 1, groupIds: [], scale: [1, 1], opacity: 100, angle: 0, index: null, boundElements: null, link: null, locked: false, frameId: null, crop: null, strokeColor: "#000", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 1, roundness: null, updated: 1 };
    window.__excalidraw.addFiles([
      { id: "web", mimeType: "image/png", dataURL: "https://example.invalid/a.png", created: 1 },
      { id: "odd", mimeType: "application/octet-stream", dataURL: "data:application/octet-stream;base64,AQID", created: 1 },
    ] as never);
    window.__excalidraw.updateScene({ elements: [{ ...base, id: "a", fileId: "web" }, { ...base, id: "b", fileId: "odd", x: 700 }] as never });
  });
  await drawRectangle(page, 700, 500);
  await expect.poll(() => saved(vault, "Test")).toEqual(["image", "image", "rectangle"]);
  expect(await readdir(join(vault, "Test.folio/assets"))).toEqual(["odd.bin"]);
  await expect(page.getByRole("alert")).toContainText("picture");
  await close();
});

test("closing asks about a whiteboard that was left unsaved", async () => {
  const { app, page } = await withTwo();
  await breakSaving(app);
  await drawRectangle(page);
  await item(page, "Other").click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await expect(page.getByRole("alert")).toContainText("Test");
  const closed = app.waitForEvent("close");
  const asked = app.evaluate(({ BrowserWindow, app }) => new Promise((done) => {
    app.once("will-quit", () => done((globalThis as any).asked));
    BrowserWindow.getAllWindows()[0]!.close();
  }));
  expect(await asked).toBe(1);
  await closed;
});

test("coming back to an unsaved whiteboard continues where it was", async () => {
  const { app, vault, page, close } = await withTwo();
  const repair = await breakSaving(app);
  await drawRectangle(page);
  await item(page, "Other").click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await item(page, "Test").click();
  await expect.poll(() => shapes(page)).toEqual(["rectangle"]);
  await repair();
  await drawRectangle(page, 800, 500);
  await page.waitForTimeout(6500); // past the retry of the first save
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await saved(vault, "Test")).toEqual(["rectangle", "rectangle"]);
  await close();
  expect(await saved(vault, "Test")).toEqual(["rectangle", "rectangle"]);
});

test("follows the open whiteboard when something else renames it", async () => {
  test.skip(process.platform === "win32", "Windows doesn't rename a folder that's being watched");
  const { vault, page, close } = await withTwo();
  await drawRectangle(page);
  await rename(join(vault, "Test.folio"), join(vault, "Moved.folio"));
  await isOpen(page, "Moved");
  await drawRectangle(page, 800, 500);
  await item(page, "Other").click();
  await expect.poll(() => saved(vault, "Moved")).toEqual(["rectangle", "rectangle"]);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await readdir(vault)).not.toContain("Test.folio");
  await close();
});

test("a change from outside just before autosave isn't overwritten", async () => {
  const { vault, page, close } = await withTwo();
  await drawRectangle(page);
  await expect.poll(() => saved(vault, "Test")).toEqual(["rectangle"]);
  const expected = ["rectangle"];
  for (const [round, wait] of [900, 950, 980, 1010].entries()) {
    const file = JSON.parse(await readFile(await pageFile(vault, "Test"), "utf8"));
    await drawRectangle(page, 500 + round * 150, 520);
    await page.waitForTimeout(wait);
    file.elements.push({ ...file.elements[0], id: `outside${round}`, type: "ellipse", index: null, x: 100 * round });
    await writeFile(await pageFile(vault, "Test"), JSON.stringify(file));
    expected.push("ellipse", "rectangle");
    await expect.poll(async () => (await saved(vault, "Test")).sort(), { timeout: 6000 }).toEqual([...expected].sort());
    await expect.poll(async () => (await shapes(page)).sort()).toEqual([...expected].sort());
  }
  await close();
});

test("a shape that was brought back stays when another program saves the file", async () => {
  const { vault, page, close } = await withTwo();
  await drawRectangle(page, 500, 300);
  await drawRectangle(page, 800, 300);
  await expect.poll(() => saved(vault, "Test")).toHaveLength(2);
  // Deleted on disk, in front of another shape; then changed here, before anything is saved.
  const file = JSON.parse(await readFile(await pageFile(vault, "Test"), "utf8"));
  const [first, second] = file.elements;
  await page.evaluate((id) => {
    const api = window.__excalidraw;
    api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((e) => (e.id === id ? { ...e, x: 30, version: e.version + 2, versionNonce: 2 ** 31 - 1 } : e)) as never });
  }, first.id);
  await writeFile(await pageFile(vault, "Test"), JSON.stringify({ ...file, elements: [second, { ...first, isDeleted: true, version: first.version + 1 }, { ...second, id: "theirs", type: "ellipse", index: null }] }));
  await expect.poll(async () => (await shapes(page)).sort()).toEqual(["ellipse", "rectangle", "rectangle"]);
  await close();
  expect((await saved(vault, "Test")).sort()).toEqual(["ellipse", "rectangle", "rectangle"]);
});

test("a malformed whiteboard doesn't take the app down", async () => {
  const { vault, userData, page, close } = await withTwo();
  await close();
  void page;
  const file = await pageFile(vault, "Test");
  const good = JSON.parse(await readFile(file, "utf8"));
  await rm(join(vault, ".foliodraw/history"), { recursive: true, force: true });
  await writeFile(file, JSON.stringify({ ...good, elements: [null] }));
  const second = await launchApp({ userData, screen: "broken" });
  await expect(second.page.getByText("This file can't be opened")).toBeVisible();
  await item(second.page, "Other").click();
  await second.page.waitForFunction(() => window.__excalidraw);
  await drawRectangle(second.page);
  await second.close();
  expect(await saved(vault, "Other")).toEqual(["rectangle"]);
});

test("a problem while drawing leaves the rest of the app working", async () => {
  const { page, close } = await withTwo();
  await page.evaluate(() => {
    // Valid as a file, but nothing Excalidraw can draw.
    window.__excalidraw.updateScene({ elements: [{ id: "x", type: "freedraw", x: 0, y: 0, width: 1, height: 1, version: 1, versionNonce: 1, groupIds: null, points: null }] as never });
  }).catch(() => {});
  await item(page, "Other").click();
  await expect.poll(() => shapes(page)).toEqual([]);
  await close();
});

test("starts with a vault that has a folder it may not read", async () => {
  test.skip(process.platform !== "linux", "uses Linux permissions");
  const { vault, userData, close } = await withTwo();
  await close();
  await mkdir(join(vault, "lost+found"));
  await chmod(join(vault, "lost+found"), 0);
  const second = await launchApp({ userData });
  await isOpen(second.page, "Test");
  // Without a report for each change, coming back to the window finds them.
  await new Vault(vault, "x").createDocument("", "Arrived");
  await second.page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(item(second.page, "Arrived")).toBeVisible();
  await second.close();
  await chmod(join(vault, "lost+found"), 0o755);
});

test("says so when the vault can't be read", async () => {
  test.skip(process.platform !== "linux", "uses Linux permissions");
  const { vault, userData, close } = await withTwo();
  await close();
  await chmod(vault, 0);
  const second = await launchApp({ userData });
  await expect(second.page.getByRole("button", { name: "Look again" })).toBeVisible();
  await chmod(vault, 0o755);
  await second.page.getByRole("button", { name: "Look again" }).click();
  await isOpen(second.page, "Test");
  await second.close();
});

test("changing the vault's folder says when the drawing can't be saved first", async () => {
  const { app, page } = await withTwo();
  await breakSaving(app);
  const folder = await tempDir();
  await app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as never), folder);
  await drawRectangle(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Change folder" }).click();
  await expect(dialog.getByRole("alert")).toContainText("couldn't be saved");
  expect(await shapes(page)).toEqual(["rectangle"]);
  const closed = app.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await closed;
});

test("replacing everything at once keeps the drawing in the history", async () => {
  const { page, close } = await withTwo();
  await drawRectangle(page, 500, 300);
  await drawRectangle(page, 800, 300);
  await page.evaluate(() => {
    const [a] = window.__excalidraw.getSceneElements();
    window.__excalidraw.updateScene({ elements: [{ ...a!, id: "new", type: "ellipse" }] as never });
  });
  await page.waitForTimeout(1500);
  const versions = await page.evaluate(async () => {
    const { vault } = window.folio;
    const id = (await vault.open("Test.folio")).pages[0]!.id;
    return Promise.all((await vault.versions(id)).map(async (v) => (await vault.readVersion(id, v.id)).elements.filter((e) => !e.isDeleted).map((e) => e.type)));
  });
  expect(versions).toContainEqual(["rectangle", "rectangle"]);
  await close();
});

test("links on shapes open in the browser, and never replace the app", async () => {
  const { app, page, close } = await withTwo();
  await app.evaluate(({ shell }) => {
    (globalThis as any).opened = [];
    shell.openExternal = (async (url: string) => void (globalThis as any).opened.push(url)) as never;
  });
  await drawRectangle(page, 600, 300);
  const follow = async (link: string) => {
    const at = await page.evaluate((link) => {
      const [e] = window.__excalidraw.getSceneElements();
      window.__excalidraw.updateScene({ elements: [{ ...e!, link, version: e!.version + 1 }], appState: { selectedElementIds: {} } });
      const { scrollX, scrollY, offsetLeft, offsetTop } = window.__excalidraw.getAppState();
      return { x: e!.x + e!.width + scrollX + offsetLeft + 8, y: e!.y + scrollY + offsetTop - 8 };
    }, link);
    await page.waitForTimeout(100);
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(200);
  };
  await follow("https://example.com/a");
  expect(await app.evaluate(() => (globalThis as any).opened)).toEqual(["https://example.com/a"]);
  await follow("/index.html");
  await follow("file:///etc/passwd");
  expect(await app.evaluate(() => (globalThis as any).opened)).toHaveLength(1);
  expect(await shapes(page)).toEqual(["rectangle"]);
  await close();
});

test("the app doesn't contact anyone by itself", async () => {
  // Everything it tries to reach goes through this proxy, also what the browser engine does on its own.
  const contacted: string[] = [];
  const proxy = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (request) => {
      contacted.push(String(request).split("\r\n")[0]!);
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const proxyServer = `--proxy-server=127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const [userData, vault] = [await tempDir(), await tempDir()];
  const recent = [await new Vault(vault, "test-device").createDocument("", "Test")];
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent }));
  // Windows checks the spelling of its own languages itself, so an English one would hide a download for English.
  for (const language of ["de", "fr"]) {
    const { app, page, close } = await launchApp({ userData, args: [proxyServer, `--lang=${language}`] });
    await page.evaluate(() => window.folio.pdf.print([{ svg: "<svg></svg>", size: { width: 100, height: 100 } }]));
    await page.waitForTimeout(1500);
    expect(contacted, `started in ${language}`).toEqual([]);
    if (language === "fr") {
      // The proxy does see what the app reaches for.
      await app.evaluate(({ net }) => net.fetch("https://example.test/").catch(() => {}));
      expect(contacted).toEqual(["CONNECT example.test:443 HTTP/1.1"]);
    }
    await close();
  }
  proxy.close();
});
