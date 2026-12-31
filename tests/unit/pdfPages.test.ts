import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPdfPages, type PdfPages } from "../../src/renderer/pdf/pdfPages";
import type { PdfFile } from "../../src/renderer/pdf/pdfFile";

const opened: { isClosed: boolean; finish: (() => void)[] }[] = [];
vi.mock("../../src/renderer/pdf/pdfFile", () => ({
  UnusablePdf: class extends Error {},
  openPdf: async () => {
    const file = { isClosed: false, finish: [] as (() => void)[] };
    opened.push(file);
    return {
      pageCount: 7,
      draw: () => new Promise((done) => file.finish.push(() => done({} as ImageBitmap))),
      isBroken: () => false,
      close: () => (file.isClosed = true),
    } as unknown as PdfFile;
  },
}));

let pages: PdfPages;
const region = { scale: 1, x: 0, y: 0, width: 10, height: 10 };
const draw = () => pages.draw({ file: "f", page: 1 } as never, region, new AbortController().signal);

beforeEach(() => {
  vi.useFakeTimers();
  opened.length = 0;
  vi.stubGlobal("window", { folio: { freeMemory: async () => {}, vault: { readAssetPart: async () => ({ bytes: new Uint8Array(1), size: 1 }) } } });
  pages = createPdfPages(() => "Doc.folio");
});
afterEach(() => {
  pages.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("closes a file that isn't used for a while, and opens it again", async () => {
  const [first, second] = [draw(), draw()];
  await vi.advanceTimersByTimeAsync(0);
  opened[0]!.finish[0]!();
  await first;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened[0]!.isClosed).toBe(false); // the second page is still being drawn
  opened[0]!.finish[1]!();
  await second;
  await vi.advanceTimersByTimeAsync(1000);
  expect(opened[0]!.isClosed).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(opened[0]!.isClosed).toBe(true);

  const again = draw();
  await vi.advanceTimersByTimeAsync(0);
  opened[1]!.finish[0]!();
  await again;
  expect(opened).toHaveLength(2);
});

it("stays open while pages are drawn one after the other", async () => {
  for (let i = 0; i < 10; i++) {
    const drawing = draw();
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.finish[i]!();
    await drawing;
    await vi.advanceTimersByTimeAsync(2000);
  }
  expect(opened).toHaveLength(1);
});

it("closes a file it only counted pages in", async () => {
  expect(await pages.count("f")).toBe(7);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(opened[0]!.isClosed).toBe(true);
});
