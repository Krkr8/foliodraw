import { expect, test, type Page } from "@playwright/test";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { launchApp, tempDir, type LaunchedApp } from "./app";
import { exportAs } from "./exporting";

const [LEFT, RIGHT, Y] = [420, 720, 420];

/** One quick line with the pen, with few points and no stop at the end. */
async function line(page: Page) {
  await page.keyboard.press("p");
  await page.mouse.move(LEFT, Y);
  await page.mouse.down();
  await page.mouse.move(RIGHT, Y, { steps: 5 });
  await page.mouse.up();
}
/** Where the line's ink ends, in units from where the pen touched the canvas. */
const end = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>("canvas.static")!;
    const { data, width, height } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    const { scrollX, zoom } = window.__excalidraw.getAppState();
    let right = -1;
    for (let i = 0; i < width * height; i++) if (data[i * 4 + 3]! > 128 && data[i * 4]! < 100 && data[i * 4 + 1]! < 100 && data[i * 4 + 2]! < 100) right = Math.max(right, (i % width) + 1);
    return right / devicePixelRatio / zoom.value - scrollX - window.__excalidraw.getSceneElements()[0]!.x;
  });

for (const kind of ["whiteboard", "notebook"] as const)
  test(`a quick stroke in a ${kind} still ends at the same place after reopening and in exports`, async () => {
    const vault = await tempDir();
    const options = kind === "notebook" ? { notebook: 1 } : {};
    let launched: LaunchedApp = await launchApp({ vault, ...options });
    await line(launched.page);
    await expect.poll(() => end(launched.page)).toBeGreaterThan(200);
    const drawn = await end(launched.page);
    expect(Math.abs(drawn - (RIGHT - LEFT))).toBeLessThan(4);

    if (kind === "notebook") {
      const file = await exportAs(launched, "PDF");
      const pdf = await getDocument({ data: new Uint8Array(file), verbosity: 0 }).promise;
      const { fnArray, argsArray } = await (await pdf.getPage(1)).getOperatorList();
      // How wide each shape on the page is, in the app's units.
      const widths: number[] = [];
      let scale = 96 / 72;
      const outer: number[] = [];
      for (const [i, kind] of fnArray.entries()) {
        if (kind === OPS.save) outer.push(scale);
        else if (kind === OPS.restore) scale = outer.pop()!;
        else if (kind === OPS.transform) scale *= argsArray[i][0] as number;
        else if (kind === OPS.constructPath) widths.push((argsArray[i][2][2] - argsArray[i][2][0]) * scale);
      }
      // The stroke's other end is round and reaches a little beyond where the pen touched.
      expect(widths.some((width) => Math.abs(width - drawn - 3) < 2), `${drawn}: ${widths}`).toBe(true);
    }
    await launched.app.close();
    launched = await launchApp({ vault, document: null });
    await launched.page.getByRole("treeitem", { name: "Test" }).click();
    await launched.page.waitForFunction(() => window.__excalidraw?.getSceneElements().length === 1);
    await expect.poll(async () => Math.abs((await end(launched.page)) - drawn), { message: "after reopening" }).toBeLessThan(1.5); // one pixel
    await launched.close();
  });
