import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../../../src/main/vault/vault";

let root: string;
let vault: Vault;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "foliodraw-pdf-"));
  vault = new Vault(root, "device-1");
});
afterEach(async () => {
  await vault.idle();
  await rm(root, { recursive: true, force: true });
});

const bytes = new TextEncoder().encode("%PDF-1.7 a small file");
const id = createHash("sha256").update(bytes).digest("hex");
const sizes = [
  { width: 794, height: 1123 },
  { width: 1123, height: 794 },
  { width: 300, height: 400 },
];

it("takes only sizes a page can have, and leaves nothing behind otherwise", async () => {
  const path = await vault.createDocument("", "Notes", "notebook");
  for (const width of [NaN, Infinity, 0, -5, "794", null]) {
    const wrong = [sizes[0]!, { width, height: 100 } as never];
    await expect(vault.importPdf("", "Slides", bytes, wrong)).rejects.toThrow("size");
    await expect(vault.insertPdf(path, null, bytes, wrong)).rejects.toThrow("size");
  }
  expect(await readdir(root)).toEqual(["Notes.folio"]);
  expect(await readdir(join(root, path, "assets")).catch(() => [])).toEqual([]);
  expect((await vault.open(path)).pages).toHaveLength(1);
});

describe("importing a PDF", () => {
  it("makes a page for each of the file's pages, and stores the file once", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    expect(path).toBe("Slides.folio");
    const { document, pages, skipped, unreadable } = await vault.open(path);
    expect(document).toMatchObject({ kind: "pdf", notebook: { side: { v: "left" }, size: { v: sizes[0] } } });
    expect(pages.map(({ pdf }) => pdf)).toEqual([1, 2, 3].map((page) => ({ file: id, page })));
    expect(pages.map(({ size }) => size!.v)).toEqual(sizes);
    expect([skipped, unreadable]).toEqual([[], []]);
    expect(await readdir(join(root, path, "assets"))).toEqual([`${id}.pdf`]);
    expect(new Uint8Array(await readFile(join(root, path, "assets", `${id}.pdf`)))).toEqual(bytes);
    expect(await vault.tree()).toMatchObject([{ name: "Slides", kind: "pdf" }]);
  });

  it("copies a file from its place", async () => {
    const from = join(root, "original.pdf");
    await writeFile(from, bytes);
    const path = await vault.importPdf("", "Slides", from, sizes.slice(0, 1));
    expect(await readdir(join(root, path, "assets"))).toEqual([`${id}.pdf`]);
    expect(new Uint8Array(await readFile(from))).toEqual(bytes);
  });

  it("copies a file that's write-protected, and the copy isn't", async () => {
    const from = join(root, "original.pdf");
    await writeFile(from, bytes);
    await chmod(from, 0o444);
    const path = await vault.importPdf("", "Slides", from, sizes);
    expect((await stat(join(root, path, "assets", `${id}.pdf`))).mode & 0o200).toBe(0o200);
    await chmod(from, 0o644); // Windows couldn't delete it
  });

  it("gives it a name that's free and works on every system", async () => {
    const names = [];
    for (const name of ["Slides", "slides", "Slides", "Physics: what?", "  ...  ", "con", "x".repeat(300), "ملاحظات"]) names.push(await vault.importPdf("", name, bytes, sizes));
    expect(names).toEqual(["Slides", "slides 2", "Slides 3", "Physics what", "PDF", "con PDF", "x".repeat(110), "ملاحظات"].map((name) => `${name}.folio`));
  });

  it("leaves nothing behind if it fails", async () => {
    await expect(vault.importPdf("", "Slides", join(root, "gone.pdf"), sizes)).rejects.toThrow();
    await expect(vault.importPdf("", "Slides", bytes, [])).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  // One file for all of them: on Windows, Defender looks at every new file, and 1,000 took 3 s.
  it("imports 1,000 pages quickly", async () => {
    const start = performance.now();
    const path = await vault.importPdf("", "Long", bytes, Array.from({ length: 1000 }, () => sizes[0]!));
    expect(performance.now() - start).toBeLessThan(1500); // under 100 ms, unless the computer is busy
    const { pages } = await vault.open(path);
    expect(pages.map(({ pdf }) => pdf!.page)).toEqual(Array.from({ length: 1000 }, (_, i) => i + 1));
  });
});

describe("reading parts of it", () => {
  it("gives what was asked for, and the whole size", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    const part = await vault.readAssetPart(path, id, 5, 8);
    expect(new TextDecoder().decode(part.bytes)).toBe("1.7");
    expect(part.size).toBe(bytes.length);
    expect((await vault.readAssetPart(path, id, 10, 9999)).bytes).toEqual(bytes.slice(10));
    expect((await vault.readAssetPart(path, id, 9999, 99999)).bytes).toHaveLength(0);
  });
  it("refuses ids that lead elsewhere, and says if it's missing", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    await expect(vault.readAssetPart(path, "../document", 0, 9)).rejects.toThrow();
    await expect(vault.readAssetPart(path, "nothing", 0, 9)).rejects.toThrow("missing");
  });
});

it("keeps a page's place in the PDF when its details change, and when its document is copied", async () => {
  const path = await vault.importPdf("", "Slides", bytes, sizes);
  const [first, second] = (await vault.open(path)).pages;
  await vault.movePage(path, first!.id, second!.id);
  await vault.changePage(path, first!.id, { deleted: true });
  await vault.changePage(path, first!.id, { deleted: false });
  expect((await vault.open(path)).pages.map(({ pdf }) => pdf!.page)).toEqual([2, 1, 3]);
  const { page, rev } = await vault.readPage(path, first!.id);
  await vault.writePage(path, page, rev);
  expect((await vault.open(path)).pages.map(({ pdf }) => pdf!.page)).toEqual([2, 1, 3]);
  expect((await stat(join(root, path, "assets", `${id}.pdf`))).size).toBe(bytes.length);
});

it("doesn't use a page that points nowhere", async () => {
  const path = await vault.importPdf("", "Slides", bytes, sizes);
  const [first] = (await vault.open(path)).pages;
  const { page } = await vault.readPage(path, first!.id);
  const file = join(root, path, "pages", `${first!.id}.json`);
  await writeFile(file, JSON.stringify(page));
  for (const pdf of [{ file: "../../x", page: 1 }, { file: id, page: 0 }, { file: id, page: 1.5 }, "x"]) {
    const page = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...page, folio: { ...page.folio, pdf } }));
    expect((await vault.open(path)).pages, JSON.stringify(pdf)).toHaveLength(2);
  }
});

describe("pages nobody has changed", () => {
  const filesIn = async (path: string, folder: string) => (await readdir(join(root, path, folder)).catch(() => [])).sort();
  const shape = { id: "s", type: "rectangle", isDeleted: false, version: 1 } as never;
  const places = async (path: string) => (await vault.open(path)).pages.map(({ pdf }) => pdf!.page);

  it("share one file, and get their own when they change", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    expect(await filesIn(path, "pages")).toEqual([]);
    expect(await filesIn(path, "lists")).toHaveLength(1);
    expect(await vault.tree()).toMatchObject([{ modified: expect.closeTo(Date.now(), -5) }]);

    const [first, second] = (await vault.open(path)).pages;
    const { page, rev, recovered } = await vault.readPage(path, second!.id);
    expect(page).toMatchObject({ type: "excalidraw", version: 2, elements: [], folio: second });
    expect(recovered).toBe(false);
    expect(await vault.readPageIfChanged(path, second!.id, rev)).toBeNull();
    expect(await vault.versions(second!.id)).toEqual([]); // nothing to go back to yet

    expect(await vault.writePage(path, { ...page, elements: [shape] }, rev)).toHaveProperty("rev");
    expect(await filesIn(path, "pages")).toEqual([`${second!.id}.json`]);
    expect((await vault.readPage(path, second!.id)).page.elements).toHaveLength(1);
    await vault.changePage(path, first!.id, { deleted: true });
    expect(await places(path)).toEqual([2, 3]);
    expect((await vault.deletedPages(path)).map(({ head }) => head.id)).toEqual([first!.id]);
  });

  it("don't take the place of a page whose own file went away while it's open", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    const [first] = (await vault.open(path)).pages;
    const { page } = await vault.readPage(path, first!.id);
    const saved = await vault.writePage(path, { ...page, elements: [shape] });
    await rm(join(root, path, "pages", `${first!.id}.json`));
    await expect(vault.readPageIfChanged(path, first!.id, "rev" in saved ? saved.rev : "")).rejects.toThrow("ENOENT");
  });

  it("get their own ids in a copied document, each of them once", async () => {
    const path = await vault.importPdf("", "Slides", bytes, sizes);
    const original = (await vault.open(path)).pages;
    const { page } = await vault.readPage(path, original[1]!.id);
    await vault.writePage(path, { ...page, elements: [shape] });
    await vault.idle();
    await cp(join(root, path), join(root, "Copy.folio"), { recursive: true });
    vault = new Vault(root, "device-1");
    const copy = await vault.open("Copy.folio");
    expect(copy.pages.map(({ pdf }) => pdf!.page)).toEqual([1, 2, 3]);
    expect(copy.skipped).toEqual([]);
    const ids = new Set([...original, ...copy.pages].map(({ id }) => id));
    expect(ids.size).toBe(6);
    expect(copy.pages.every(({ docId }) => docId === copy.document.id)).toBe(true);
    expect(await filesIn("Copy.folio", "lists")).toHaveLength(1);
    expect((await vault.readPage("Copy.folio", copy.pages[1]!.id)).page.elements).toHaveLength(1);
    expect((await vault.open("Copy.folio")).pages).toEqual(copy.pages);
    expect((await vault.open(path)).pages).toEqual(original);
  });

  it("are missed when their file is damaged, and second copies of it don't count", async () => {
    const path = await vault.createDocument("", "Notes", "notebook");
    const [first] = (await vault.open(path)).pages;
    await vault.insertPdf(path, first!.id, bytes, sizes);
    const [name] = await filesIn(path, "lists");
    const file = join(root, path, "lists", name!);
    const text = await readFile(file, "utf8");
    await writeFile(file.replace(".json", "-LAPTOP.json"), text);
    expect((await vault.open(path)).pages).toHaveLength(4);
    vault = new Vault(root, "device-1");
    await writeFile(file, text.slice(0, 300));
    const { pages, unreadable } = await vault.open(path);
    expect(pages.map(({ id }) => id)).toEqual([first!.id]);
    expect(unreadable).toHaveLength(1);
    // It was only half there so far.
    await writeFile(file, text);
    expect((await vault.open(path)).pages).toHaveLength(4);
  });
});

describe("inserting a PDF's pages", () => {
  it("puts them after a page of any notebook, and stores the file once", async () => {
    const path = await vault.createDocument("", "Notes", "notebook");
    const [first] = (await vault.open(path)).pages;
    const [{ head: last }] = await vault.addPage(path, first!.id);
    const changes = await vault.insertPdf(path, first!.id, bytes, sizes);
    await vault.insertPdf(path, last.id, bytes, sizes.slice(0, 1));
    const { document, pages } = await vault.open(path);
    expect(document.kind).toBe("notebook");
    expect(pages.map(({ id, pdf }) => pdf?.page ?? id)).toEqual([first!.id, 1, 2, 3, last.id, 1]);
    expect(pages.slice(1, 4)).toEqual(changes.map(({ head }) => head));
    expect(pages.slice(1, 4).map(({ size }) => size!.v)).toEqual(sizes);
    expect(await readdir(join(root, path, "assets"))).toEqual([`${id}.pdf`]);
  });
  it("leaves the notebook as it was if it fails", async () => {
    const path = await vault.createDocument("", "Notes", "notebook");
    const [first] = (await vault.open(path)).pages;
    await expect(vault.insertPdf(path, first!.id, join(root, "gone.pdf"), sizes)).rejects.toThrow();
    await expect(vault.insertPdf(path, "not-there", bytes, sizes)).rejects.toThrow();
    expect((await vault.open(path)).pages).toHaveLength(1);
    expect(await readdir(join(root, path, "assets"))).toEqual([]);
  });
  it("isn't for whiteboards", async () => {
    const path = await vault.createDocument("", "Board");
    const [first] = (await vault.open(path)).pages;
    await expect(vault.insertPdf(path, first!.id, bytes, sizes)).rejects.toThrow("notebook");
  });
});

it("clears out what an interrupted import left behind, unless it may still be going on elsewhere", async () => {
  const path = await vault.importPdf("", "Slides", bytes, sizes);
  await vault.createFolder("", "Physics");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const leave = async (place: string, isFolder: boolean, time?: Date) => {
    const at = join(root, place);
    if (isFolder) await mkdir(join(at, "assets"), { recursive: true });
    else await writeFile(at, "half");
    if (time) await utimes(at, time, time);
  };
  await leave(".new-old", true, old);
  await leave("Physics/.new-old", true, old);
  await leave("Physics/.new-now", true);
  await leave(`${path}/assets/.old.tmp`, false, old);
  await leave(`${path}/assets/.now.tmp`, false);
  await vault.tidy();
  expect((await readdir(root)).filter((name) => name.startsWith(".new"))).toEqual([]);
  expect(await readdir(join(root, "Physics"))).toEqual([".new-now"]);
  expect((await readdir(join(root, path, "assets"))).sort()).toEqual([".now.tmp", `${id}.pdf`].sort());
});

it("counts an import as something that's going on", async () => {
  const importing = vault.importPdf("", "Slides", new Uint8Array(50_000_000), sizes);
  let isDone = false;
  void importing.then(() => (isDone = true));
  await vault.idle(); // right away: the app may be closing
  await Promise.resolve();
  expect(isDone).toBe(true);
});

it("gives a page's file as text without recording a version, and nothing for a page nobody changed", async () => {
  const path = await vault.importPdf("", "Slides", bytes, sizes);
  const [first] = (await vault.open(path)).pages;
  expect(await vault.pageText(path, first!.id)).toBe("");
  const { page } = await vault.readPage(path, first!.id);
  await writeFile(join(root, path, "pages", `${first!.id}.json`), JSON.stringify(page));
  expect(JSON.parse(await vault.pageText(path, first!.id))).toEqual(page);
  expect(await vault.versions(first!.id)).toEqual([]);
  await expect(vault.pageText(path, "../document")).rejects.toThrow();
});
