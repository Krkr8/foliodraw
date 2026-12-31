import type { ElectronApplication, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { sendPointer } from "./pointer";

/** The numbers are only comparable on one computer: the maintainer's laptop. */
export const isMeasured = process.platform === "linux" && hostname() === "Potato";

/** Milliseconds from a click in the sidebar until the document's first page can be used, with at least that many shapes. */
export const openingTime = (page: Page, name: string, pages: number, shapes = 0) =>
  page.evaluate(
    async ([name, pages, shapes]) => {
      const button = [...document.querySelectorAll<HTMLElement>("nav button, nav [role=treeitem]")].find((element) => element.textContent?.trim() === name)!;
      const start = performance.now();
      button.click();
      const isReady = () => document.querySelector(`[data-page='1 / ${pages}']`) && window.__excalidraw.getSceneElements().length >= shapes;
      while (!isReady()) await new Promise((done) => requestAnimationFrame(done));
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      return performance.now() - start;
    },
    [name, pages, shapes] as const,
  );

/** Fast, but one can still see the pages go by: five pages in a second. */
export const scrollThrough = (page: Page, pages: number) =>
  page.evaluate(async (pages) => {
    const api = window.__excalidraw;
    const start = performance.now();
    const from = api.getAppState().scrollY;
    for (let now = start; now < start + pages * 200; now = await new Promise<number>(requestAnimationFrame)) {
      api.updateScene({ appState: { scrollY: from - ((now - start) / 1000) * 5 * 1147 } });
    }
  }, pages);

/** Four wavy lines with the pen. */
export async function writeLines(page: Page) {
  for (let line = 0; line < 4; line++) {
    await sendPointer(page, "down", { x: 500, y: 200 + line * 60 });
    for (let i = 0; i < 80; i++) await sendPointer(page, "move", { x: 500 + i * 5, y: 200 + line * 60 + Math.sin(i / 3) * 20 });
    await sendPointer(page, "up", { x: 900, y: 200 + line * 60 });
  }
}

/** The browser engine does this by itself when nothing happened for about 20 seconds. */
export async function cleanUp(page: Page) {
  await (await page.context().newCDPSession(page)).send("HeapProfiler.collectGarbage");
  await page.waitForTimeout(1000);
}

/** Collects the time between frames until the function it returns is called. */
export async function measureFrames(page: Page) {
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

/** Of each of the app's processes, in megabytes. On Linux, memory they share counts once; on Windows it's what each has for itself. */
export async function memoryByProcess(app: ElectronApplication): Promise<Record<string, number>> {
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map(({ pid, type, memory }) => ({ pid, type, own: memory.privateBytes })));
  const each: Record<string, number> = {};
  for (const { pid, type, own } of metrics) {
    const kilobytes = own ?? Number(/^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => ""))?.[1] ?? 0);
    each[type] = (each[type] ?? 0) + Math.round(kilobytes / 1024);
  }
  return each;
}
export const memoryOf = async (app: ElectronApplication) => Object.values(await memoryByProcess(app)).reduce((sum, megabytes) => sum + megabytes, 0);
