/*
 * Measures syncing: `npx rolldown tool/measure-sync.ts --platform node --format esm -o /tmp/measure-sync.mjs && node --expose-gc /tmp/measure-sync.mjs`
 * Two vaults and a folder between them, in the system's temporary place.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "../src/main/sync/engine";
import { folderStorage } from "../src/main/sync/folderStorage";
import { Vault } from "../src/main/vault/vault";
import type { PageFile } from "../src/shared/types";

const PAGES = Number(process.env.PAGES ?? 1000);
const DOCUMENTS = Number(process.env.DOCUMENTS ?? 100);
const STROKES = Number(process.env.STROKES ?? 60);

const root = await mkdtemp(join(tmpdir(), "foliodraw-measure-"));
const stroke = (i: number) => ({
  id: randomUUID().slice(0, 21), type: "freedraw", x: i, y: i, width: 40, height: 20, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100,
  groupIds: [], frameId: null, index: `a${i.toString(36).padStart(3, "0")}V`, roundness: null, seed: i, version: 20, versionNonce: i * 7919, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  points: Array.from({ length: 30 }, (_, n) => [n * 1.234, Math.sin(n) * 10]), pressures: Array.from({ length: 30 }, () => 0.5), simulatePressure: false,
});
const page = (docId: string, id: string, i: number): PageFile => ({
  type: "excalidraw", version: 2, source: "foliodraw",
  folio: { format: 1, id, docId, position: { v: `a${i.toString(36).padStart(3, "0")}V`, n: 1, d: "a" }, deleted: { v: false, n: 1, d: "a" }, size: { v: { width: 794, height: 1123 }, n: 1, d: "a" }, paper: { v: null, n: 1, d: "a" } },
  elements: Array.from({ length: STROKES }, (_, n) => stroke(n)) as never, appState: { viewBackgroundColor: "#ffffff" }, files: {},
});

const vaults = await Promise.all(["a", "b"].map(async (id) => (await mkdir(join(root, id)), new Vault(join(root, id), id))));
const [a, b] = vaults as [Vault, Vault];
await mkdir(join(root, "shared"));
let bytes = 0;
const place: { path: string; docId: string; ids: string[] }[] = [];
for (let d = 0; d < DOCUMENTS; d++) {
  // One large notebook with half of the pages, and the rest in the others.
  const path = await a.createDocument("", `Notebook ${d}`, "notebook");
  const docId = (await a.open(path)).document.id;
  const count = d ? Math.ceil(PAGES / 2 / (DOCUMENTS - 1 || 1)) : Math.ceil(PAGES / 2);
  const ids = Array.from({ length: count }, () => randomUUID());
  for (const [i, id] of ids.entries()) {
    const text = JSON.stringify(page(docId, id, i));
    bytes += text.length;
    await writeFile(join(a.locate(path), "pages", `${id}.json`), text);
  }
  place.push({ path, docId, ids });
}
console.log(`${PAGES} pages in ${DOCUMENTS} notebooks, ${(bytes / 1e6).toFixed(0)} MB`);

const storage = folderStorage(join(root, "shared"));
const syncs = [createSync(a, storage, "a"), createSync(b, storage, "b")] as const;
let peak = 0;
const time = async (name: string, action: () => Promise<unknown>) => {
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  peak = before;
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
  const start = performance.now();
  await action();
  const took = performance.now() - start;
  clearInterval(timer);
  peak = Math.max(peak, process.memoryUsage().rss);
  globalThis.gc?.();
  console.log(`${name.padEnd(46)} ${took.toFixed(took < 100 ? 1 : 0).padStart(7)} ms   memory ${(before / 1e6).toFixed(0)}, at most ${(peak / 1e6).toFixed(0)}, after ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
};
const check = (sync: (typeof syncs)[number]) => {
  if (sync.status.state !== "done" || sync.status.waiting) throw new Error(JSON.stringify(sync.status));
};
await time("first upload", () => syncs[0].now());
await time("first download", () => syncs[1].now());
syncs.forEach(check);
await time("look at everything, nothing new", () => syncs[0].now());
await time("look at everything again", () => syncs[0].now());
const idle = syncs[0] as unknown as { run(): Promise<void> };
await idle.run();
for (let i = 0; i < 3; i++) await time("look whether something is new", () => idle.run());
const { path, ids } = place[0]!;
for (let i = 0; i < 2; i++) {
  const { page: old, rev } = await a.readPage(path, ids[i]!);
  await a.writePage(path, { ...old, elements: [...old.elements, stroke(900 + i) as never] }, rev);
  syncs[0].touched([`${path}/pages/${ids[i]}.json`]);
  await time("one page of the large one changed: upload", () => idle.run());
  await time("one page of the large one changed: download", () => (syncs[1] as unknown as { run(): Promise<void> }).run());
}
syncs.forEach(check);
await rm(root, { recursive: true });
