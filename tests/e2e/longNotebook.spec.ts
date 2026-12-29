import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { createNotebook, launchApp, tempDir } from "./app";
import { goTo, live, pagesOnDisk, STEP, stroke } from "./pages";
import { sendPointer } from "./pointer";

/** Lines of handwriting: 20 short strokes in each line. */
function strokes(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const points = Array.from({ length: 20 }, (_, k) => [+(k * 1.13 + Math.sin(k + i) * 2).toFixed(4), +(Math.sin(k / 2 + i) * 9).toFixed(4)]);
    return {
      ...{ id: `PAGE-${i}`, type: "freedraw", x: 110 + (i % 20) * 32, y: 60 + Math.floor(i / 20) * 40, width: 24, height: 18, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent" },
      ...{ fillStyle: "solid", strokeWidth: 0.5, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: `a${String(i).padStart(4, "1")}V`, roundness: null, seed: i + 1 },
      ...{ version: 3, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, simulatePressure: false, lastCommittedPoint: null },
      ...{ points, pressures: points.map((_, k) => +(0.4 + Math.sin(k) / 5).toFixed(4)) },
    };
  });
}

async function longNotebook(count: number, strokesOnEach: number) {
  const [folder, userData] = [await tempDir(), await tempDir()];
  const vault = new Vault(folder, "test-device");
  const path = await createNotebook(vault, "Long", count);
  const { pages } = await vault.open(path);
  await vault.idle();
  const elements = JSON.stringify(strokes(strokesOnEach));
  for (const { id } of pages) {
    const file = join(folder, path, "pages", `${id}.json`);
    const page = await readFile(file, "utf8");
    await writeFile(file, page.replace(/"elements":\s*\[\]/, () => `"elements":${elements.replaceAll("PAGE", id)}`));
  }
  await vault.createDocument("", "Short");
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault: folder, recent: ["Short.folio"] }));
  return { folder, ...(await launchApp({ userData })) };
}

/** Collects the time between frames until the function it returns is called. */
async function measureFrames(page: Page) {
  await page.evaluate(() => {
    const times: number[] = ((window as any).__times = []);
    let last = performance.now();
    const tick = (now: number) => {
      times.push(now - last);
      last = now;
      if ((window as any).__times === times) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (what: string) => {
    const times = await page.evaluate(() => {
      const times = (window as any).__times as number[];
      (window as any).__times = null;
      return times.slice(1);
    });
    times.sort((a, b) => a - b);
    const at = (part: number) => times[Math.floor(times.length * part)]!;
    console.log(`${what}: median frame ${at(0.5).toFixed(1)} ms, slowest twentieth from ${at(0.95).toFixed(1)} ms, slowest ${times.at(-1)!.toFixed(1)} ms, ${times.length} frames`);
    return at(0.5);
  };
}

/** Of all the app's processes, in megabytes. Memory they share counts once. */
async function memoryOf(app: ElectronApplication) {
  const pids = await app.evaluate(({ app }) => app.getAppMetrics().map(({ pid }) => pid));
  const each = await Promise.all(pids.map(async (pid) => Number(/^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => ""))?.[1] ?? 0) / 1024));
  return each.reduce((sum, megabytes) => sum + megabytes, 0);
}

test("a notebook with 300 full pages opens quickly and stays smooth", { tag: "@speed" }, async () => {
  test.skip(process.platform !== "linux" || hostname() !== "Potato", "measured on the maintainer's laptop only");
  test.setTimeout(90_000);
  const { app, page, close } = await longNotebook(300, 500);

  const opening = await page.evaluate(async (strokes) => {
    const button = [...document.querySelectorAll<HTMLElement>("nav button, nav [role=treeitem]")].find((element) => element.textContent?.trim() === "Long")!;
    const start = performance.now();
    button.click();
    const { isReady } = { isReady: () => document.querySelector("[data-page='1 / 300']") && window.__excalidraw.getSceneElements().length >= strokes };
    while (!isReady()) await new Promise((done) => requestAnimationFrame(done));
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    return performance.now() - start;
  }, 500);
  console.log(`opening: ${opening.toFixed(0)} ms`);

  await page.waitForTimeout(500);
  let stop = await measureFrames(page);
  await page.evaluate(async () => {
    const api = window.__excalidraw;
    const start = performance.now();
    const from = api.getAppState().scrollY;
    // Fast, but one can still see the pages go by: five pages in a second.
    for (let now = start; now < start + 8000; now = await new Promise<number>(requestAnimationFrame)) {
      api.updateScene({ appState: { scrollY: from - ((now - start) / 1000) * 5 * 1147 } });
    }
  });
  const scrolling = await stop("scrolling through 40 pages");

  await page.getByRole("toolbar", { name: "Pages" }).getByRole("textbox").fill("150");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("toolbar", { name: "Pages" })).toHaveAttribute("data-page", "150 / 300");
  await page.waitForTimeout(1000);
  const before = await page.evaluate(() => window.__excalidraw.getSceneElements().length);
  await page.evaluate(() => window.__excalidraw.setActiveTool({ type: "freedraw" }));
  stop = await measureFrames(page);
  for (let line = 0; line < 4; line++) {
    await sendPointer(page, "down", { x: 500, y: 200 + line * 60 });
    for (let i = 0; i < 80; i++) await sendPointer(page, "move", { x: 500 + i * 5, y: 200 + line * 60 + Math.sin(i / 3) * 20 });
    await sendPointer(page, "up", { x: 900, y: 200 + line * 60 });
  }
  const drawing = await stop("drawing on page 150");
  expect(await page.evaluate(() => window.__excalidraw.getSceneElements().length)).toBe(before + 4);

  const peak = await memoryOf(app);
  // The browser engine does this by itself when nothing happened for about 20 seconds.
  await (await page.context().newCDPSession(page)).send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(1000);
  const memory = await memoryOf(app);
  console.log(`memory: ${peak.toFixed(0)} MB while working, ${memory.toFixed(0)} MB after cleaning up`);

  expect(opening).toBeLessThan(1000);
  expect(scrolling).toBeLessThanOrEqual(20);
  expect(drawing).toBeLessThanOrEqual(20);
  expect(memory).toBeLessThan(700);
  expect(peak).toBeLessThan(1300);
  await close();
});

test("after a long way, everything still works", async () => {
  const { folder, page, close } = await longNotebook(60, 300);
  await page.getByRole("treeitem", { name: "Long" }).click();
  const bar = page.getByRole("toolbar", { name: "Pages" });
  await expect(bar).toHaveAttribute("data-page", "1 / 60");
  await page.keyboard.press("p");
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { theme: "dark", currentItemStrokeColor: "#e03131" } }));
  // Far enough that Excalidraw is made to forget the first pages.
  for (let number = 1; number <= 58; number += 3) {
    await goTo(page, number);
    await expect.poll(() => page.evaluate((x) => window.__excalidraw.getSceneElements().some((e) => Math.abs(e.y - x) < 1123), (number - 1) * STEP)).toBe(true);
  }
  const { count, state } = await page.evaluate(() => {
    const { activeTool, theme, currentItemStrokeColor, zoom } = window.__excalidraw.getAppState();
    return { count: window.__excalidraw.getSceneElements().length, state: { tool: activeTool.type, theme, currentItemStrokeColor, zoom: zoom.value } };
  });
  expect(state).toEqual({ tool: "freedraw", theme: "dark", currentItemStrokeColor: "#e03131", zoom: 1 });

  const shapes = () => page.evaluate(() => window.__excalidraw.getSceneElements().length);
  await stroke(page, 58, [100, 500], [400, 500]);
  await expect.poll(shapes).toBe(count + 1);
  await page.keyboard.press("Control+z");
  await expect.poll(shapes).toBe(count);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(shapes).toBe(count + 1);
  await close();
  const pages = await pagesOnDisk(folder, "Long");
  expect(pages.map((page) => live(page).length)).toEqual(pages.map((_, i) => (i === 57 ? 301 : 300)));
});
