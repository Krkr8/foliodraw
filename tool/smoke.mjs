// Starts a packaged app with temporary data and makes a whiteboard and a notebook:
//   node tool/smoke.mjs <executable>
import { _electron } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runHidden } from "./hidden.mjs";

const executable = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(executable)) {
  console.error(`${process.argv[2] ?? "executable"}: not found`);
  process.exit(1);
}
if (process.platform === "linux" && !process.env.FOLIODRAW_HIDDEN && !process.env.HEADED) {
  process.exit(runHidden(process.execPath, [fileURLToPath(import.meta.url), executable]));
}

const data = mkdtempSync(join(tmpdir(), "foliodraw-smoke-"));
mkdirSync(join(data, "vault"));
writeFileSync(join(data, "settings.json"), JSON.stringify({ vault: join(data, "vault") }));
let app;
try {
  app = await _electron.launch({
    executablePath: executable,
    env: { ...process.env, FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: data },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector("[data-screen=empty]"), null, { timeout: 30_000 });
  // Makes a whiteboard and waits until Excalidraw has drawn it.
  await page.getByRole("button", { name: "New whiteboard" }).first().click();
  await page.keyboard.type("Smoke");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__excalidraw && document.querySelector("canvas.interactive"), null, { timeout: 30_000 });
  await page.getByRole("button", { name: "New notebook" }).first().click();
  await page.keyboard.type("Pages");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add page" }).click();
  await page.waitForFunction(() => document.querySelector("[data-page='2 / 2']"), null, { timeout: 30_000 });
  // Printing needs a hidden window, joining a library that is loaded only then.
  const pdf = await page.evaluate(async () => {
    const part = await window.folio.pdf.print([{ svg: "<svg></svg>", size: { width: 794, height: 1123 } }]);
    const { size } = await window.folio.pdf.finish([part, part], "Test");
    return size > 500 && new TextDecoder("latin1").decode(part.slice(0, 5));
  });
  if (pdf !== "%PDF-") throw new Error("It can't make PDFs");
  console.log(`OK: FolioDraw ${await app.evaluate(({ app }) => app.getVersion())} started`);
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await app?.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
