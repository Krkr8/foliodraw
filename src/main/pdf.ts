import { BrowserWindow, session, type Session } from "electron";
import type { PrintPage } from "../shared/bridge";

const ORIGIN = "app://print";
const TIME_LIMIT_MS = 120_000;
const CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** Windows that are printing. */
const printing = new Set<BrowserWindow>();
/** The app closes. An invisible window would keep it running. */
export const stopPrinting = () => printing.forEach((window) => window.destroy());

const documents = new Map<string, string>();
let prepared: Session | null = null;
let count = 0;

/** A place of its own that is only in memory, runs no scripts and reaches nothing but the document to print. */
function printSession(): Session {
  if (prepared) return prepared;
  prepared = session.fromPartition("print");
  prepared.setSpellCheckerEnabled(false);
  prepared.protocol.handle("app", ({ url }) => {
    const html = documents.get(url);
    return new Response(html ?? null, { status: html ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CONTENT_SECURITY_POLICY } });
  });
  prepared.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !url.startsWith(`${ORIGIN}/`) && !url.startsWith("data:") }));
  return prepared;
}

const toHtml = (pages: readonly PrintPage[]) => `<!doctype html>
<style>
body { margin: 0 }
div { overflow: hidden; break-after: page }
div:last-child { break-after: auto }
svg { display: block; width: 100%; height: 100% }
${pages.map(({ size: { width, height } }, i) => `@page p${i} { size: ${width}px ${height}px; margin: 0 } #p${i} { page: p${i}; width: ${width}px; height: ${height}px }`).join("\n")}
</style>
${pages.map(({ svg }, i) => `<div id="p${i}">${svg}</div>`).join("\n")}`;

/** Makes a PDF with one page for each SVG. */
export async function printPdf(pages: readonly PrintPage[]): Promise<Uint8Array> {
  const url = `${ORIGIN}/${++count}`;
  documents.set(url, toHtml(pages));
  const window = new BrowserWindow({ show: false, webPreferences: { session: printSession(), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  printing.add(window);
  const { webContents } = window;
  webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  webContents.on("will-navigate", (event) => event.preventDefault());
  let timer: NodeJS.Timeout;
  const tooLong = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("Printing took too long")), TIME_LIMIT_MS)));
  const print = async () => {
    await window.loadURL(url);
    await webContents.executeJavaScript("document.fonts.ready.then(() => null)");
    return webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
  };
  try {
    return await Promise.race([print(), tooLong]);
  } finally {
    clearTimeout(timer!);
    documents.delete(url);
    printing.delete(window);
    window.destroy();
  }
}

/** One PDF from everything that was printed for it. */
export async function finishPdf(parts: readonly Uint8Array[], title: string): Promise<Uint8Array> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const whole = await PDFDocument.create();
  whole.setTitle(title);
  whole.setCreator("FolioDraw");
  for (const part of parts) {
    const read = await PDFDocument.load(part);
    for (const page of await whole.copyPages(read, read.getPageIndices())) whole.addPage(page);
  }
  return whole.save();
}
