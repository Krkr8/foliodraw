import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultHolder } from "../../../src/main/vault/holder";
import { SettingsStore } from "../../../src/main/settings";
import { Vault } from "../../../src/main/vault/vault";
import { watchVault } from "../../../src/main/vault/watcher";
import type { PageFile } from "../../../src/shared/types";
import { openFirst } from "./openFirst";

let root: string;
let vault: Vault;
let path: string;
let page: PageFile;
let file: string;
const reopened = () => new Vault(root, "device-1");
const shape = (id: string, extra: object = {}) => ({ id, type: "rectangle", isDeleted: false, version: 1, ...extra }) as unknown as PageFile["elements"][number];
const withShapes = (...ids: string[]): PageFile => ({ ...page, elements: ids.map((id) => shape(id)) });
const pagesFolder = () => join(root, path, "pages");
const historyOf = async (id: string) => Promise.all((await vault.versions(id)).map(async (version) => (await vault.readVersion(id, version.id)).elements.map((e) => e.id)));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "foliodraw-safety-"));
  vault = reopened();
  path = await vault.createDocument("", "Ideas");
  ({ page } = await openFirst(vault, path));
  file = join(pagesFolder(), `${page.folio.id}.json`);
});
afterEach(async () => {
  await vault.idle();
  await rm(root, { recursive: true, force: true });
});

const onLinux = process.platform === "linux" && process.getuid?.() !== 0 ? it : it.skip;

describe("changes by other programs", () => {
  it("doesn't overwrite one, but hands it over and keeps it in the history", async () => {
    const { rev } = await openFirst(vault, path);
    const mine = await vault.writePage(path, withShapes("mine"), rev);
    if ("conflict" in mine) throw new Error("no conflict expected");
    await writeFile(file, JSON.stringify(withShapes("mine", "theirs")));
    const second = await vault.writePage(path, withShapes("mine", "newer"), mine.rev);
    expect(second).toMatchObject({ conflict: withShapes("mine", "theirs") });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(withShapes("mine", "theirs"));
    expect(await historyOf(page.folio.id)).toContainEqual(["mine", "theirs"]);
    // With both sides combined, it saves.
    expect(await vault.writePage(path, withShapes("mine", "theirs", "newer"), second.rev)).not.toHaveProperty("conflict");
    expect(JSON.parse(await readFile(file, "utf8")).elements).toHaveLength(3);
  });

  it("notices one that arrives while it's saving", async () => {
    const { rev } = await openFirst(vault, path);
    const inner = vault as unknown as { changedSince(...args: unknown[]): Promise<unknown> };
    const check = inner.changedSince.bind(vault);
    vi.spyOn(inner, "changedSince").mockImplementationOnce(async (...args) => {
      const result = await check(...args);
      await writeFile(file, JSON.stringify(withShapes("theirs"))); // after the check, before the new file is in place
      return result;
    });
    expect(await vault.writePage(path, withShapes("mine"), rev)).toMatchObject({ conflict: withShapes("theirs") });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(withShapes("theirs"));
    expect((await readdir(pagesFolder())).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("puts a half-written file aside instead of losing it", async () => {
    const { rev } = await openFirst(vault, path);
    await writeFile(file, '{"type":');
    expect(await vault.writePage(path, withShapes("mine"), rev)).not.toHaveProperty("conflict");
    expect(JSON.parse(await readFile(file, "utf8")).elements).toHaveLength(1);
    const aside = (await readdir(pagesFolder())).find((name) => name.includes(".damaged-"))!;
    expect(await readFile(join(pagesFolder(), aside), "utf8")).toBe('{"type":');
  });

  it("opens a document that has a sync program's second copy, and names it", async () => {
    const copy = `${page.folio.id}-LAPTOP-7F3K.json`;
    await cp(file, join(pagesFolder(), copy));
    const opened = await vault.open(path);
    expect(opened.pages.map((p) => p.id)).toEqual([page.folio.id]);
    expect(opened.skipped).toEqual([copy]);
    expect(await readdir(pagesFolder())).toContain(copy);
  });

  it("finds a document that was renamed", async () => {
    const { document } = await vault.open(path);
    await mkdir(join(root, "Folder"));
    await rename(join(root, path), join(root, "Folder/New.folio"));
    expect(await vault.pathOf(document.id)).toBe("Folder/New.folio");
    expect(await vault.pathOf("nothing")).toBeNull();
  });
});

describe("the right document", () => {
  it("refuses a page that belongs to another one", async () => {
    const other = await vault.createDocument("", "Other");
    await expect(vault.writePage(other, page)).rejects.toThrow();
    expect(await readdir(join(root, other, "pages"))).toHaveLength(1);
  });

  it("gives a copied document its own ids, so their histories stay apart", async () => {
    await vault.writePage(path, withShapes("original"));
    await cp(join(root, path), join(root, "Copy.folio"), { recursive: true });
    vault = reopened();
    await vault.tree();
    const copy = await openFirst(vault, "Copy.folio");
    expect(copy.document.id).not.toBe(page.folio.docId);
    expect(copy.pages).toHaveLength(1);
    expect(copy.page.folio.id).not.toBe(page.folio.id);
    expect(copy.page.folio.docId).toBe(copy.document.id);
    expect(copy.page.elements.map((e) => e.id)).toEqual(["original"]);
    // Nothing changes for the original, nor for the copy the next time.
    expect((await vault.open(path)).pages[0]).toEqual(page.folio);
    expect((await reopened().open("Copy.folio")).document.id).toBe(copy.document.id);

    await vault.writePage("Copy.folio", { ...copy.page, elements: [shape("copy")] });
    await writeFile(join(root, "Copy.folio/pages", `${copy.page.folio.id}.json`), "");
    const recovered = await openFirst(vault, "Copy.folio");
    expect(recovered.page.folio.docId).toBe(copy.document.id);
  });
});

describe("damage", () => {
  it.each([
    ["an empty shape", { elements: [null] }],
    ["a stroke without points", { elements: [shape("s", { type: "freedraw" })] }],
    ["no shapes at all", { elements: undefined }],
  ])("brings a page with %s back from its history", async (_name, broken) => {
    await vault.writePage(path, withShapes("good"));
    vault = reopened();
    await openFirst(vault, path); // records it
    await vault.idle();
    await writeFile(file, JSON.stringify({ ...page, ...broken }));
    const opened = await openFirst(vault, path);
    expect(opened.recovered).toBe(true);
    expect(opened.page.elements.map((e) => e.id)).toEqual(["good"]);
  });

  it("fills in a missing background", async () => {
    await writeFile(file, JSON.stringify({ ...withShapes("a"), appState: undefined }));
    expect((await openFirst(vault, path)).page.appState).toEqual({ viewBackgroundColor: "#ffffff" });
  });

  onLinux("doesn't take a file it can't read right now for a damaged one", async () => {
    await chmod(file, 0);
    await expect(vault.open(path)).rejects.toThrow();
    await chmod(file, 0o644);
    expect(await readdir(pagesFolder())).toEqual([`${page.folio.id}.json`]);
  });

  it("keeps the damaged page in place if its replacement can't be written", async () => {
    await writeFile(file, "{");
    vi.spyOn(vault as unknown as { write(): Promise<void> }, "write").mockRejectedValueOnce(new Error("disk full"));
    await expect(openFirst(vault, path)).rejects.toThrow("disk full");
    expect(await readdir(pagesFolder())).toContain(`${page.folio.id}.json`);
    expect((await openFirst(vault, path)).recovered).toBe(true);
  });
});

describe("folders FolioDraw can't use", () => {
  onLinux("opens a vault with a folder it may not read", async () => {
    await mkdir(join(root, "lost+found"));
    await chmod(join(root, "lost+found"), 0);
    expect((await vault.tree()).map((node) => node.name)).toEqual(["Ideas"]);
    const stop = watchVault(vault, () => {});
    stop();
    const settings = new SettingsStore(join(root, "settings.json"));
    settings.set({ vault: root });
    expect(new VaultHolder(settings, () => {}).root).toBe(root);
    await chmod(join(root, "lost+found"), 0o755);
  });

  onLinux("uses folders with names Windows wouldn't allow", async () => {
    await mkdir(join(root, "Lecture 10:30"));
    await rename(join(root, path), join(root, "Lecture 10:30/a\\b.folio"));
    const [folder] = await vault.tree();
    expect(folder).toMatchObject({ name: "Lecture 10:30", children: [{ name: "a\\b" }] });
    expect((await vault.open("Lecture 10:30/a\\b.folio")).pages).toHaveLength(1);
  });
});

it("keeps images of a kind it doesn't know", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  await vault.addAsset(path, "img", "application/octet-stream", bytes);
  expect(await vault.readAsset(path, "img")).toEqual({ mime: "application/octet-stream", bytes });
});
