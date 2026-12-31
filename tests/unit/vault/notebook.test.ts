import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../../../src/main/vault/vault";
import type { PageFile, PageHead } from "../../../src/shared/types";

let root: string;
let vault: Vault;
let path: string;
let first: PageHead;
const pageFile = (id: string) => join(root, path, "pages", `${id}.json`);
const onDisk = async (id: string): Promise<PageFile> => JSON.parse(await readFile(pageFile(id), "utf8"));
const order = async (from = vault) => (await from.open(path)).pages.map((page) => page.id);
const shape = (id: string) => ({ id, type: "rectangle", isDeleted: false, version: 1 }) as unknown as PageFile["elements"][number];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "foliodraw-notebook-"));
  vault = new Vault(root, "device-1");
  path = await vault.createDocument("", "Lectures", "notebook");
  first = (await vault.open(path)).pages[0]!;
});
afterEach(async () => {
  await vault.idle();
  await rm(root, { recursive: true, force: true });
});

it("starts with one A4 page, grid paper and the margin on the left", async () => {
  const { document, pages } = await vault.open(path);
  expect(document).toMatchObject({ kind: "notebook", notebook: { side: { v: "left", n: 1, d: "device-1" }, paper: { v: "grid" }, size: { v: { width: 794, height: 1123 } } } });
  expect(pages).toHaveLength(1);
  expect(first).toMatchObject({ docId: document.id, size: { v: { width: 794, height: 1123 } }, paper: { v: null } });
  expect(await vault.tree()).toMatchObject([{ type: "document", name: "Lectures", kind: "notebook" }]);
});

describe("adding pages", () => {
  it("puts one between two others, a hundred times at the same place", async () => {
    const [{ head: last }] = await vault.addPage(path, first.id);
    const added: string[] = [];
    for (let i = 0; i < 100; i++) added.unshift((await vault.addPage(path, first.id))[0].head.id);
    expect(await order()).toEqual([first.id, ...added, last.id]);
  });
  it("puts one at the start", async () => {
    const [{ head }] = await vault.addPage(path, null);
    expect(await order()).toEqual([head.id, first.id]);
  });
  it("lands right after a page that shares its position with others", async () => {
    // Two devices added a page at the same place before they synced.
    for (const id of ["zz-1", "zz-2", "zz-3"]) await writeFile(pageFile(id), JSON.stringify({ ...(await onDisk(first.id)), folio: { ...first, id } }));
    const before = await order();
    const changed = await vault.addPage(path, before[1]!);
    const expected = [before[0], before[1], changed[0].head.id, before[2], before[3]];
    expect(await order()).toEqual(expected);
    expect(await order(new Vault(root, "device-2"))).toEqual(expected);
    expect(changed.map(({ head }) => head.id).sort()).toEqual([changed[0].head.id, before[2], before[3]].sort());
  });
  it("uses the size and paper it's given", async () => {
    const [{ head }] = await vault.addPage(path, first.id, { size: { width: 500, height: 400 }, paper: "lines" });
    expect(head).toMatchObject({ size: { v: { width: 500, height: 400 } }, paper: { v: "lines" } });
    await vault.changeNotebook(path, { size: { width: 816, height: 1056 } });
    expect((await vault.addPage(path, head.id))[0].head).toMatchObject({ size: { v: { width: 816, height: 1056 } }, paper: { v: null } });
  });
});

it("moves pages", async () => {
  const [{ head: second }] = await vault.addPage(path, first.id);
  const [{ head: third }] = await vault.addPage(path, second.id);
  await vault.movePage(path, first.id, second.id);
  expect(await order()).toEqual([second.id, first.id, third.id]);
  await vault.movePage(path, third.id, null);
  expect(await order()).toEqual([third.id, second.id, first.id]);
});

describe("changing details", () => {
  it("counts each change of a detail, and leaves the others alone", async () => {
    const other = new Vault(root, "device-2");
    const { head, rev } = await other.changePage(path, first.id, { paper: "dots" });
    expect(head.paper).toEqual({ v: "dots", n: 2, d: "device-2" });
    expect(head).toEqual({ ...first, paper: head.paper });
    expect((await vault.readPage(path, first.id)).rev).toBe(rev);
    const changed = await other.changeNotebook(path, { side: "right" });
    expect(changed.notebook).toMatchObject({ side: { v: "right", n: 2, d: "device-2" }, paper: { n: 1, d: "device-1" } });
    expect((await vault.open(path)).document).toEqual(changed);
  });
  it("hides a deleted page and keeps its file", async () => {
    const [{ head }] = await vault.addPage(path, first.id);
    await vault.changePage(path, head.id, { deleted: true });
    expect(await order()).toEqual([first.id]);
    expect(await readdir(join(root, path, "pages"))).toContain(`${head.id}.json`);
    await vault.changePage(path, head.id, { deleted: false });
    expect(await order()).toEqual([first.id, head.id]);
  });
  it("keeps strokes and details apart when both change at once", async () => {
    const { page, rev } = await vault.readPage(path, first.id);
    const drawn = { ...page, elements: [shape("a")] };
    const [saved, changed] = await Promise.all([vault.writePage(path, drawn, rev), vault.changePage(path, first.id, { paper: "lines" })]);
    expect(saved).not.toHaveProperty("conflict");
    const file = await onDisk(first.id);
    expect(file.elements).toHaveLength(1);
    expect(file.folio.paper).toMatchObject({ v: "lines" });
    expect((await vault.readPage(path, first.id)).rev).toBe(changed.rev);
  });
  it("never writes older details over newer ones", async () => {
    const { page } = await vault.readPage(path, first.id);
    await vault.changePage(path, first.id, { paper: "lines" });
    await vault.writePage(path, { ...page, elements: [shape("a")] });
    expect((await onDisk(first.id)).folio.paper).toMatchObject({ v: "lines", n: 2 });
  });
});

describe("damage", () => {
  it("opens the other pages, and brings the damaged one back when it's read", async () => {
    const [{ head }] = await vault.addPage(path, first.id);
    const [{ head: last }] = await vault.addPage(path, head.id);
    const { page } = await vault.readPage(path, head.id);
    await vault.writePage(path, { ...page, elements: [shape("good")] });
    await vault.keepVersion({ ...page, elements: [shape("good")] });
    await writeFile(pageFile(head.id), "{");
    vault = new Vault(root, "device-1");
    expect(await order()).toEqual([first.id, head.id, last.id]);
    const read = await vault.readPage(path, head.id);
    expect(read.recovered).toBe(true);
    expect(read.page.elements).toEqual([shape("good")]);
    expect((await vault.readPage(path, head.id)).recovered).toBe(false);
  });
  it("names a damaged page that has no earlier version", async () => {
    await writeFile(pageFile("broken"), "{");
    const opened = await vault.open(path);
    expect(opened.pages.map((page) => page.id)).toEqual([first.id]);
    expect(opened.skipped).toEqual(["broken.json"]);
  });
});

it("reads a page again only if it changed", async () => {
  const { rev } = await vault.readPage(path, first.id);
  expect(await vault.readPageIfChanged(path, first.id, rev)).toBeNull();
  await vault.changePage(path, first.id, { paper: "dots" });
  expect(await vault.readPageIfChanged(path, first.id, rev)).toMatchObject({ page: { folio: { paper: { v: "dots" } } } });
});

describe("when something is wrong with a page's file", () => {
  it.skipIf(process.platform === "win32")("opens the others and names the one that can't be read now", async () => {
    const [{ head: second }] = await vault.addPage(path, first.id);
    await chmod(pageFile(second.id), 0);
    const { pages, unreadable } = await vault.open(path);
    expect(pages.map(({ id }) => id)).toEqual([first.id]);
    expect(unreadable).toEqual([second.id]);
    await chmod(pageFile(first.id), 0);
    await expect(vault.open(path)).rejects.toThrow();
    await chmod(pageFile(first.id), 0o600);
    await chmod(pageFile(second.id), 0o600);
    expect(await order()).toEqual([first.id, second.id]);
    expect((await vault.open(path)).unreadable).toEqual([]);
  });
  it("gives a notebook a page if two devices deleted all of them", async () => {
    await vault.changePage(path, first.id, { deleted: true });
    const { pages } = await vault.open(path);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.id).not.toBe(first.id);
    expect(await order()).toEqual([pages[0]!.id]);
  });
});

it("lists deleted pages, the last one first, and brings them back", async () => {
  const [{ head: second }] = await vault.addPage(path, first.id);
  const [{ head: third }] = await vault.addPage(path, second.id);
  expect(await vault.deletedPages(path)).toEqual([]);
  await vault.changePage(path, third.id, { deleted: true });
  await new Promise((done) => setTimeout(done, 20));
  await vault.changePage(path, second.id, { deleted: true });
  const deleted = await vault.deletedPages(path);
  expect(deleted.map(({ head }) => head.id)).toEqual([second.id, third.id]);
  expect(Math.abs(deleted[0]!.time - Date.now())).toBeLessThan(5000);
  await vault.changePage(path, third.id, { deleted: false });
  expect(await order()).toEqual([first.id, third.id]);
});

it("keeps a deleted page that someone wrote on without knowing", async () => {
  const [{ head }] = await vault.addPage(path, first.id);
  const { page, rev } = await vault.readPage(path, head.id);
  const written = { ...page, folio: { ...page.folio, edits: { 7: 1 } } };
  const saved = await vault.writePage(path, written, rev);
  await vault.changePage(path, head.id, { deleted: true });
  expect(await order()).toEqual([first.id]);
  // Saving again what the deletion had seen doesn't bring it back.
  await vault.writePage(path, written);
  expect(await order()).toEqual([first.id]);
  await vault.writePage(path, { ...written, folio: { ...written.folio, edits: { 7: 1, 8: 1 } } });
  expect(await order()).toEqual([first.id, head.id]);
  expect(saved).toHaveProperty("rev");
});
