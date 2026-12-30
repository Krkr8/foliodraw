import { app, BrowserWindow, session, type Session } from "electron";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FinishedPdf, PrintPage } from "../shared/bridge";
import type { Assembly } from "./assemblePdf";
import createWorker from "./assembleWorker?nodeWorker";
import { copyAtomic } from "./vault/atomicWrite";
import { checkId } from "./vault/ids";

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
  const window = new BrowserWindow({ show: false, webPreferences: { session: printSession(), spellcheck: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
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

const waiting = () => join(app.getPath("temp"), `foliodraw-export-${process.pid}`);
const placeOf = (id: string) => join(waiting(), `${checkId(id)}.pdf`);

/** One PDF from everything that was printed for it. It's put together in a thread of its own, since a large one takes seconds. */
export async function finishPdf(assembly: Assembly): Promise<FinishedPdf> {
  // An older one that nobody saved.
  removeFinished();
  await mkdir(waiting(), { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const worker = createWorker({ workerData: { assembly, to: placeOf(id) } });
  await new Promise<void>((done, fail) => {
    worker.once("message", (problem: string | null) => (problem === null ? done() : fail(new Error(problem))));
    worker.once("error", fail);
    worker.once("exit", () => fail(new Error("The PDF couldn't be made")));
  }).finally(() => void worker.terminate());
  return { id, size: (await stat(placeOf(id))).size };
}

/** Saves a finished PDF, or throws it away without `to`. */
export async function takeFinished({ id }: FinishedPdf, to: string | null): Promise<void> {
  if (to !== null) await copyAtomic(placeOf(id), to);
  await rm(placeOf(id), { force: true });
}

export function removeFinished() {
  try {
    rmSync(waiting(), { recursive: true, force: true });
  } catch {
    // The system clears this folder, too.
  }
}
