import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeAtomic } from "../../../src/main/vault/atomicWrite";
import { BadName } from "../../../src/main/vault/names";
import { Vault } from "../../../src/main/vault/vault";
import type { PageFile } from "../../../src/shared/types";
import { openFirst } from "./openFirst";

let root: string;
let vault: Vault;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "foliodraw-vault-"));
  vault = new Vault(root, "device-1");
});
afterEach(async () => {
  await vault.idle();
  await rm(root, { recursive: true, force: true });
});

const shape = (id: string, extra: object = {}) => ({ id, type: "rectangle", isDeleted: false, ...extra }) as unknown as PageFile["elements"][number];
const firstPage = async (path: string) => (await openFirst(vault, path)).page;
const names = async () => {
  const flat = (nodes: Awaited<ReturnType<Vault["tree"]>>): string[] =>
    nodes.flatMap((node) => [`${node.type} ${node.path}`, ...(node.type === "folder" ? flat(node.children) : [])]);
  return flat(await vault.tree());
};

describe("documents", () => {
  it("creates a whiteboard with one empty page", async () => {
    const path = await vault.createDocument("", "Ideas");
    expect(path).toBe("Ideas.folio");
    const { document, pages, page } = await openFirst(vault, path);
    expect(document).toMatchObject({ format: 1, kind: "whiteboard" });
    expect(pages).toHaveLength(1);
    expect(page).toMatchObject({ type: "excalidraw", version: 2, source: "foliodraw", elements: [], files: {} });
    expect(pages[0]).toMatchObject({ docId: document.id, position: { d: "device-1" }, deleted: { v: false } });
  });
  it("keeps deleted shapes", async () => {
    const path = await vault.createDocument("", "Ideas");
    const page = await firstPage(path);
    await vault.writePage(path, { ...page, elements: [shape("a", { isDeleted: true })] });
    expect((await firstPage(path)).elements).toEqual([shape("a", { isDeleted: true })]);
  });
  it("won't save into a document that is gone", async () => {
    const path = await vault.createDocument("", "Ideas");
    const page = await firstPage(path);
    await vault.trash(path);
    await expect(vault.writePage(path, page)).rejects.toThrow();
    expect(await names()).toEqual([]);
  });
  it.skipIf(process.platform === "win32")("keeps the old page if writing fails", async () => {
    const path = await vault.createDocument("", "Ideas");
    const page = await firstPage(path);
    await chmod(join(root, path, "pages"), 0o500);
    await expect(vault.writePage(path, { ...page, elements: [shape("a")] })).rejects.toThrow();
    await chmod(join(root, path, "pages"), 0o700);
    expect(await firstPage(path)).toEqual(page);
  });
});

describe("images", () => {
  it("never rewrites one", async () => {
    const path = await vault.createDocument("", "Ideas");
    await vault.addAsset(path, "id1", "image/png", Buffer.from("first"));
    await vault.addAsset(path, "id1", "image/png", Buffer.from("second"));
    const asset = await vault.readAsset(path, "id1");
    expect(asset.mime).toBe("image/png");
    expect(Buffer.from(asset.bytes).toString()).toBe("first");
    expect(await readdir(join(root, path, "assets"))).toEqual(["id1.png"]);
  });
  it("refuses an id that is a path", async () => {
    const path = await vault.createDocument("", "Ideas");
    await expect(vault.addAsset(path, "../evil", "image/png", Buffer.from("x"))).rejects.toThrow();
  });
});

describe("folders", () => {
  it("lists folders first, in natural order", async () => {
    await vault.createDocument("", "B");
    await vault.createFolder("", "Week 10");
    await vault.createFolder("", "Week 9");
    await vault.createDocument("Week 9", "محاضرة ١");
    expect(await names()).toEqual(["folder Week 9", "document Week 9/محاضرة ١.folio", "folder Week 10", "document B.folio"]);
  });
  it("shows names without the ending, and hides its own files", async () => {
    await vault.createDocument("", "Ideas");
    await mkdir(join(root, ".git"));
    await writeFile(join(root, "notes.txt"), "");
    expect((await vault.tree()).map((node) => node.name)).toEqual(["Ideas"]);
  });
  it("renames and moves", async () => {
    await vault.createFolder("", "Physics");
    const path = await vault.createDocument("", "Ideas");
    const { id } = (await vault.open(path)).document;
    expect(await vault.rename(path, "Plans")).toBe("Plans.folio");
    expect(await vault.move("Plans.folio", "Physics")).toBe("Physics/Plans.folio");
    expect((await vault.open("Physics/Plans.folio")).document.id).toBe(id);
    expect(await vault.rename("Physics", "Maths")).toBe("Maths");
    expect(await names()).toEqual(["folder Maths", "document Maths/Plans.folio"]);
  });
  it("changes only the case of a name", async () => {
    expect(await vault.rename(await vault.createDocument("", "ideas"), "Ideas")).toBe("Ideas.folio");
    expect(await names()).toEqual(["document Ideas.folio"]);
  });
  it("won't move a folder into itself", async () => {
    await vault.createFolder("", "A");
    await vault.createFolder("A", "B");
    await expect(vault.move("A", "A/B")).rejects.toThrow();
    expect(await names()).toEqual(["folder A", "folder A/B"]);
  });
  it("refuses names that differ only by case", async () => {
    await vault.createDocument("", "Ideas");
    await expect(vault.createDocument("", "ideas")).rejects.toThrow(BadName);
    const other = await vault.createDocument("", "Other");
    await expect(vault.rename(other, "IDEAS")).rejects.toThrow(BadName);
  });
  it("moves deleted documents to the trash", async () => {
    const path = await vault.createDocument("", "Ideas");
    await vault.trash(path);
    expect(await names()).toEqual([]);
    const [day] = await readdir(join(root, ".foliodraw/trash"));
    expect(await readdir(join(root, ".foliodraw/trash", day!))).toEqual(["Ideas.folio"]);
  });
});

it.each(["../secret.folio", "a/../../secret.folio", "/etc/x.folio", ".foliodraw/x.folio", ...(process.platform === "win32" ? ["C:\\x.folio", "C:x.folio"] : []), ""])("stays inside the vault: %j", async (path) => {
  await expect(vault.open(path)).rejects.toThrow("isn't in the vault");
  await expect(vault.trash(path)).rejects.toThrow("isn't in the vault");
});

describe("writeAtomic", () => {
  it("replaces a file", async () => {
    const file = join(root, "file.json");
    await writeAtomic(file, "one");
    await writeAtomic(file, "two");
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(root)).toEqual(["file.json"]);
  });
  it("leaves nothing behind when it fails", async () => {
    await mkdir(join(root, "taken/full"), { recursive: true });
    await expect(writeAtomic(join(root, "taken"), "data")).rejects.toThrow();
    expect(await readdir(root)).toEqual(["taken"]);
  });
  it("survives many writes at once", async () => {
    const file = join(root, "file.json");
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(file, String(i).repeat(1000))));
    expect(new Set(await readFile(file, "utf8")).size).toBeLessThanOrEqual(2);
    expect(await readdir(root)).toEqual(["file.json"]);
  });
});
