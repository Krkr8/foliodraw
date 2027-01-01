import { chmod, cp, mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { folderStorage } from "../../../src/main/sync/folderStorage";
import type { Storage } from "../../../src/main/sync/storage";
import type { PageFile } from "../../../src/shared/types";
import { contents, draw, firstPage, paths, seen, settle, shapesOn, World, writtenAt, type Device } from "./devices";
import { visible } from "../merging";

let world: World;
let a: Device;
let b: Device;
beforeEach(async () => {
  world = await World.create();
  a = await world.device("anna");
  b = await world.device("bert");
});
afterEach(() => world.remove());

/** As the app does it for a computer that doesn't know what it uploaded. */
async function renewed(id: string): Promise<Device> {
  const old = await world.device(id, undefined, undefined, id.split("-")[0]);
  await old.sync.now();
  expect(old.isCopied).toBe(true);
  return world.device(`${id}-2`, undefined, undefined, id.split("-")[0]);
}

const pdf = new TextEncoder().encode("%PDF-1.7 a small file");
const size = { width: 794, height: 1123 };

describe("a new document", () => {
  it("arrives with its place, pages and drawings", async () => {
    await a.vault.createFolder("", "Physics");
    const path = await a.vault.createDocument("Physics", "Lecture 1", "notebook");
    await a.vault.addPage(path, null);
    await draw(a, path, { s: { x: 5 } });
    await settle(a, b);
    expect(await paths(b)).toEqual(["Physics/Lecture 1.folio"]);
    expect(await seen(b)).toEqual(await seen(a));
    expect(b.changed).toContain("Physics/Lecture 1.folio");
    expect(b.sync.status).toMatchObject({ state: "done" });
  });

  it("arrives with its images and PDF, and nobody uploads a second copy of anything", async () => {
    const path = await a.vault.importPdf("", "Slides", pdf, [size, size, size]);
    const { pages } = await a.vault.open(path);
    await a.vault.addAsset(path, "image-1", "image/png", new Uint8Array([1, 2, 3]));
    await draw(a, path, { i: { type: "image", fileId: "image-1" } }, pages[1]!.id);
    await a.sync.now();
    const before = await writtenAt(world.shared);
    await settle(b, a);
    expect(await seen(b)).toEqual(await seen(a));
    expect((await b.vault.readAsset(path, "image-1")).bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(await contents(b.root)).toEqual(await contents(a.root));
    const after = await writtenAt(world.shared);
    const fresh = Object.keys(after).filter((name) => after[name] !== before[name]);
    expect(fresh.filter((name) => !name.startsWith("devices/")).map((name) => name.split("/")[0])).toEqual(["documents"]);
  });

  it("shows up only when it's complete enough to open", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await a.sync.now();
    const [name] = Object.keys(await contents(world.shared)).filter((name) => name.startsWith("pages/"));
    const page = await readFile(join(world.shared, name!), "utf8");
    await writeFile(join(world.shared, name!), page.slice(0, 50)); // still on its way
    await b.sync.now();
    expect(await paths(b)).toEqual([]);
    expect(b.sync.status.waiting).toBe(1);
    await writeFile(join(world.shared, name!), page);
    await b.sync.now();
    expect(await paths(b)).toEqual([path]);
    expect(b.sync.status.waiting).toBe(0);
  });
});

describe("changes", () => {
  let path: string;
  beforeEach(async () => {
    path = await a.vault.createDocument("", "Notes", "notebook");
    await draw(a, path, { s: { x: 5 } });
    await settle(a, b);
  });

  it("on both sides end up on both", async () => {
    await draw(a, path, { s: { x: 50 }, fromA: {} });
    await draw(b, path, { s: { strokeColor: "red" }, fromB: {} });
    await settle(a, b);
    expect(await shapesOn(a, path)).toEqual(["fromA", "fromB", "s"]);
    expect((await firstPage(a, path)).page.elements.find(({ id }) => id === "s")).toMatchObject({ x: 50, strokeColor: "red" });
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("to the same thing: the one that lost is in the history", async () => {
    await draw(a, path, { s: { strokeColor: "red" } });
    await draw(b, path, { s: { strokeColor: "blue" } });
    await settle(a, b);
    expect(await seen(b)).toEqual(await seen(a));
    const color = async (device: Device) => (await firstPage(device, path)).page.elements[0]!.strokeColor;
    const other = (await color(b)) === "red" ? "blue" : "red";
    const id = (await b.vault.open(path)).pages[0]!.id;
    const versions = await Promise.all((await b.vault.versions(id)).filter(({ isConflict }) => isConflict).map((version) => b.vault.readVersion(id, version.id)));
    expect(versions.map(({ elements }) => elements[0]?.strokeColor)).toContain(other);
  });

  it.each([true, false])("to the same thing are noticed if both upload before they look, and whoever lost has it in the history", async (order) => {
    await draw(a, path, { s: { strokeColor: "red" } });
    await draw(b, path, { s: { strokeColor: "blue" } });
    const real = folderStorage(world.shared);
    let isFirst = true;
    const slow = await world.device("bert", {
      ...real,
      write: async (key, content) => {
        if (isFirst) {
          isFirst = false;
          await a.sync.now();
        }
        return real.write(key, content);
      },
    });
    await settle(...(order ? [slow, a] : [a, slow]));
    const id = (await a.vault.open(path)).pages[0]!.id;
    const color = (await firstPage(a, path)).page.elements[0]!.strokeColor;
    const colors = async ({ vault }: Device) => Promise.all((await vault.versions(id)).map(async (version) => ({ color: (await vault.readVersion(id, version.id)).elements[0]?.strokeColor, isConflict: !!version.isConflict })));
    const other = color === "red" ? "blue" : "red";
    expect([...(await colors(a)), ...(await colors(slow))]).toContainEqual({ color: other, isConflict: true });
    expect((await colors(other === "red" ? a : slow)).map(({ color }) => color)).toContain(other);
  });

  it.each([true, false])("to a shape that was drawn later are noticed as well", async (order) => {
    await draw(a, path, { t: {} });
    await settle(a, b);
    await draw(a, path, { t: { strokeColor: "red" } });
    await draw(b, path, { t: { strokeColor: "blue" } });
    await settle(...(order ? [a, b] : [b, a]));
    const id = (await a.vault.open(path)).pages[0]!.id;
    const colorOf = (page: PageFile) => page.elements.find(({ id }) => id === "t")!.strokeColor;
    const marked = await Promise.all([a, b].map(async ({ vault }) => Promise.all((await vault.versions(id)).filter(({ isConflict }) => isConflict).map(async (version) => colorOf(await vault.readVersion(id, version.id))))));
    expect(marked.flat()).toEqual([colorOf((await firstPage(a, path)).page) === "red" ? "blue" : "red"]);
  });

  it("one after the other aren't a conflict", async () => {
    const kept = [a, b].map(({ vault }) => vi.spyOn(vault, "keepVersion"));
    await draw(a, path, { s: { strokeColor: "red" } });
    await settle(a, b);
    await draw(b, path, { s: { strokeColor: "blue" } });
    await settle(b, a);
    await draw(a, path, { s: { strokeColor: "green" } });
    await draw(b, path, { t: {} });
    await settle(b, a);
    for (const keep of kept) expect(keep).not.toHaveBeenCalledWith(expect.anything(), true);
    expect((await firstPage(b, path)).page.elements.find(({ id }) => id === "s")!.strokeColor).toBe("green");
  });

  it("to pages: new ones, deleted ones, another order, another kind of paper", async () => {
    const [first] = (await a.vault.open(path)).pages;
    const [second] = await a.vault.addPage(path, first!.id);
    await b.vault.changeNotebook(path, { side: "right", paper: "lines" });
    await a.vault.changeNotebook(path, { size });
    await settle(a, b);
    await a.vault.changePage(path, first!.id, { deleted: true });
    await b.vault.movePage(path, second.head.id, null);
    await settle(a, b);
    expect((await a.vault.open(path)).document.notebook).toMatchObject({ side: { v: "right" }, paper: { v: "lines" }, size: { v: size } });
    expect((await b.vault.open(path)).pages.map(({ id }) => id)).toEqual([second.head.id]);
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("aren't announced when there are none", async () => {
    const states: string[] = [];
    const again = await world.device("bert", undefined, ({ state }) => void states.push(state));
    await again.sync.now();
    again.sync.touched([`${path}/document.json`]);
    await again.sync.now();
    expect(states).toEqual(["done"]);
  });

  it("send only what changed", async () => {
    const before = await writtenAt(world.shared);
    await a.sync.now();
    await b.sync.now();
    expect(await writtenAt(world.shared)).toEqual(before);
    await draw(a, path, { t: {} });
    await settle(a, b);
    const after = await writtenAt(world.shared);
    const fresh = Object.keys(after).filter((name) => after[name] !== before[name]);
    expect(fresh.filter((name) => name.startsWith("pages/"))).toHaveLength(1);
  });

  it("made while the others' are being taken over stay too", async () => {
    await draw(b, path, { fromB: {} });
    await b.sync.now();
    const write = a.vault.writePage.bind(a.vault);
    const spy = vi.spyOn(a.vault, "writePage").mockImplementationOnce(async (...args) => {
      await draw(a, path, { fromA: {} });
      return write(...args);
    });
    await a.sync.now();
    expect(spy).toHaveBeenCalled();
    expect(await shapesOn(a, path)).toEqual(["fromA", "fromB", "s"]);
  });

  it("are noticed even if the file has the same size and time as before", async () => {
    const id = (await a.vault.open(path)).pages[0]!.id;
    const file = join(a.root, path, "pages", `${id}.json`);
    await draw(a, path, { s: { x: 11 } });
    const mtime = new Date();
    await utimes(file, mtime, mtime);
    await a.sync.now();
    await writeFile(file, (await readFile(file, "utf8")).replace('"x":11', '"x":22'));
    await utimes(file, mtime, mtime);
    await a.sync.now();
    const sent = Object.entries(await contents(world.shared)).find(([name]) => name.endsWith(`${id}/anna.json`))![1];
    expect(sent).toContain('"x":22');
  });

  it("made while a file is missing or damaged here: it comes back from the others", async () => {
    const id = (await a.vault.open(path)).pages[0]!.id;
    await rm(join(b.root, path, "pages", `${id}.json`));
    await rm(join(b.root, ".foliodraw", "history"), { recursive: true, force: true });
    await b.sync.now();
    expect(await shapesOn(b, path)).toEqual(["s"]);
    await writeFile(join(b.root, path, "pages", `${id}.json`), "{");
    await rm(join(b.root, ".foliodraw", "history"), { recursive: true, force: true });
    await b.sync.now();
    expect(await shapesOn(b, path)).toEqual(["s"]);
    await settle(a, b);
    expect(await seen(b)).toEqual(await seen(a));
  });
});

describe("names and folders", () => {
  it("follow renaming and moving, also of a whole folder", async () => {
    await a.vault.createFolder("", "Uni");
    await a.vault.createDocument("Uni", "One");
    await a.vault.createDocument("Uni", "Two");
    await settle(a, b);
    await a.vault.rename("Uni", "University");
    await b.vault.rename("Uni/Two.folio", "Three");
    await settle(a, b);
    // The name and the folder are one thing: the later change counts, and the same one on both.
    expect(await paths(a)).toEqual(await paths(b));
    expect(await paths(a)).toContain("University/One.folio");
    await settle(a, b);
    expect(await readdir(b.root)).not.toContain((await paths(b)).some((path) => path.startsWith("Uni/")) ? "" : "Uni");
  });

  it("can be swapped", async () => {
    const [one, two] = [await a.vault.createDocument("", "One"), await a.vault.createDocument("", "Two")];
    await draw(a, one, { inOne: {} });
    await settle(a, b);
    await a.vault.rename(one, "Three");
    await a.vault.rename(two, "One");
    await a.vault.rename("Three.folio", "Two");
    await settle(a, b);
    expect(await paths(b)).toEqual(["One.folio", "Two.folio"]);
    expect(await shapesOn(b, "Two.folio")).toEqual(["inOne"]);
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("get a number if two documents have the same one, and the same number everywhere", async () => {
    const c = await world.device("cleo");
    await draw(a, await a.vault.createDocument("", "Notes"), { fromA: {} });
    await draw(b, await b.vault.createDocument("", "notes"), { fromB: {} });
    await draw(c, await c.vault.createDocument("", "NOTES"), { fromC: {} });
    await settle(a, b, c);
    expect(await paths(a)).toHaveLength(3);
    expect(new Set((await paths(a)).map((path) => path.toLowerCase())).size).toBe(3);
    for (const other of [b, c]) expect(await seen(other)).toEqual(await seen(a));
  });

  it("may differ only in capitals from another folder's", async () => {
    await a.vault.createFolder("", "Uni");
    await a.vault.createDocument("Uni", "One");
    await b.vault.createFolder("", "uni");
    await b.vault.createDocument("uni", "One");
    await settle(a, b);
    expect(await paths(a)).toHaveLength(2);
    expect((await paths(a)).map((path) => path.toLowerCase())).toEqual((await paths(b)).map((path) => path.toLowerCase()));
    expect(new Set((await paths(a)).map((path) => path.toLowerCase())).size).toBe(2);
    expect([a.sync.status.state, b.sync.status.state]).toEqual(["done", "done"]);
  });

  // Windows takes these for the same folder. `tool/like-windows.sh` runs this like there.
  it("in folders that differ only in capitals come to rest", async () => {
    await a.vault.createFolder("", "Uni");
    await b.vault.createFolder("", "uni");
    await a.vault.createDocument("Uni", "One");
    await b.vault.createDocument("uni", "Two");
    await settle(a, b);
    await settle(a, b);
    const before = await writtenAt(world.shared);
    await settle(a, b);
    expect(await writtenAt(world.shared)).toEqual(before);
    const names = async (device: Device) => (await paths(device)).map((path) => path.toLowerCase());
    expect([await names(a), await names(b)]).toEqual([["uni/one.folio", "uni/two.folio"], ["uni/one.folio", "uni/two.folio"]]);

    // Renaming the folder that way doesn't start it again, and a real move still works.
    const [one] = await paths(a);
    await rename(join(a.root, dirname(one!)), join(a.root, "between"));
    await rename(join(a.root, "between"), join(a.root, "UNI"));
    await settle(a, b);
    await settle(a, b);
    const after = await writtenAt(world.shared);
    await settle(a, b);
    expect(await writtenAt(world.shared)).toEqual(after);
    await b.vault.move((await paths(b))[0]!, "");
    await settle(b, a);
    expect(await names(a)).toEqual(await names(b));
    expect(await names(a)).toHaveLength(2);
    expect((await names(a)).filter((path) => !path.includes("/"))).toHaveLength(1);
  });

  it("don't push away something else that's already there", async () => {
    await mkdir(join(b.root, "Notes.folio"));
    await writeFile(join(b.root, "Notes.folio", "mine.txt"), "mine");
    await a.vault.createDocument("", "Notes");
    await settle(a, b);
    expect(await readFile(join(b.root, "Notes.folio", "mine.txt"), "utf8")).toBe("mine");
    expect(await paths(b)).toEqual(["Notes 2.folio"]);
    expect(await paths(a)).toEqual(["Notes.folio"]);
  });
});

describe("deleting a document", () => {
  let path: string;
  beforeEach(async () => {
    path = await a.vault.createDocument("", "Notes");
    await draw(a, path, { s: {} });
    await settle(a, b);
  });
  const trashed = async (device: Device) => Object.keys(await contents(join(device.root, ".foliodraw", "trash")).catch(() => ({}))).filter((name) => name.endsWith("document.json"));

  it("puts it in the trash everywhere", async () => {
    await a.vault.trash(path);
    await settle(a, b);
    expect([await paths(a), await paths(b)]).toEqual([[], []]);
    expect(await trashed(b)).toHaveLength(1);
    const c = await world.device("cleo");
    await settle(c, a);
    expect(await paths(c)).toEqual([]);
  });

  it("counts more than a new name", async () => {
    await a.vault.trash(path);
    await b.vault.rename(path, "Other");
    await settle(b, a);
    expect([await paths(a), await paths(b)]).toEqual([[], []]);
  });

  it("counts less than something written in it that the other didn't know", async () => {
    await a.vault.trash(path);
    await draw(b, path, { t: {} });
    await settle(a, b);
    expect(await paths(a)).toEqual([path]);
    expect(await shapesOn(a, path)).toEqual(["s", "t"]);
    expect(await seen(b)).toEqual(await seen(a));
    await a.vault.trash(path);
    await settle(a, b);
    expect(await paths(b)).toEqual([]);
  });

  it("counts less than something that was only just coming in", async () => {
    await draw(b, path, { t: {} });
    await b.sync.now();
    const real = folderStorage(world.shared);
    let isFirst = true;
    const again = await world.device("anna", {
      ...real,
      read: async (key) => {
        if (key.startsWith("pages/") && isFirst) await again.vault.trash(path);
        if (key.startsWith("pages/")) isFirst = false;
        return real.read(key);
      },
    });
    await settle(again, b);
    expect(isFirst).toBe(false);
    expect(await shapesOn(b, path)).toEqual(["s", "t"]);
    expect(await seen(b)).toEqual(await seen(again));
  });

  it("counts less than something written while another device's version was being put in", async () => {
    await draw(a, path, { fromA: {} });
    await a.sync.now();
    const real = folderStorage(world.shared);
    const slow = await world.device("bert", {
      ...real,
      read: async (key) => {
        const bytes = await real.read(key);
        if (key.startsWith("pages/")) await draw(b, path, { fromB: {} });
        return bytes;
      },
    });
    await slow.sync.now();
    await slow.sync.now();
    expect(await shapesOn(slow, path)).toEqual(expect.arrayContaining(["fromA", "fromB"]));
    await a.vault.trash(path);
    await settle(a, slow);
    for (const device of [a, slow]) expect(await shapesOn(device, path)).toEqual(expect.arrayContaining(["fromA", "fromB"]));
  });

  it("counts less than something saved right before it goes to the trash here", async () => {
    await a.vault.trash(path);
    await a.sync.now();
    const trash = b.vault.trash.bind(b.vault);
    b.vault.trash = async (path) => {
      await draw(b, path, { late: {} });
      return trash(path);
    };
    await b.sync.now();
    await settle(b, a);
    for (const device of [a, b]) expect(await shapesOn(device, path)).toEqual(["late", "s"]);
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("while an image for it is coming in leaves nothing at its place", async () => {
    await a.vault.addAsset(path, "image-1", "image/png", new Uint8Array([1, 2, 3]));
    await draw(a, path, { i: { type: "image", fileId: "image-1" } });
    await a.sync.now();
    const real = folderStorage(world.shared);
    let isFirst = true;
    const slow = await world.device("bert", {
      ...real,
      read: async (key) => {
        if (key.startsWith("documents/") && isFirst) await b.vault.trash(path);
        if (key.startsWith("documents/")) isFirst = false;
        return real.read(key);
      },
    });
    await slow.sync.now();
    expect(isFirst).toBe(false);
    expect(await readdir(b.root)).toEqual([".foliodraw"]);
    await settle(slow, a);
    expect(await paths(slow)).toEqual([path]);
    expect(await seen(slow)).toEqual(await seen(a));
  });

  it("can be taken back by moving it out of the trash", async () => {
    await a.vault.trash(path);
    await settle(a, b);
    const [name] = await trashed(b);
    await rename(dirname(join(b.root, ".foliodraw", "trash", name!)), join(b.root, "Back.folio"));
    await settle(b, a);
    expect(await paths(a)).toEqual(["Back.folio"]);
    expect(await shapesOn(a, "Back.folio")).toEqual(["s"]);
  });

  describe("long ago", () => {
    let c: Device;
    beforeEach(async () => {
      await a.vault.addAsset(path, "image-1", "image/png", new Uint8Array([1, 2, 3]));
      await draw(a, path, { i: { type: "image", fileId: "image-1" } });
      await draw(b, path, { fromB: {} });
      c = await world.device("cleo");
      await settle(a, b, c);
      await a.vault.trash(path);
      await settle(a, b);
    });
    const left = async () => Object.keys(await contents(world.shared)).filter((name) => !/^(devices|documents)\//.test(name));
    const wait = (days: number, ...devices: Device[]) => {
      for (const { id } of devices) world.ahead[id] = days;
      return settle(...devices);
    };

    it("leaves nothing large in the storage, and the trash as it is", async () => {
      await wait(89, a, b);
      expect((await left()).length).toBeGreaterThan(1);
      await wait(91, a, b);
      expect(await left()).toEqual([]);
      expect([await trashed(a), await trashed(b)].map(({ length }) => length)).toEqual([1, 1]);
      const before = await writtenAt(world.shared);
      await settle(a, b);
      expect(await writtenAt(world.shared)).toEqual(before);
    });

    it.each([["after everyone cleaned up", ["anna", "bert"]], ["when only one had cleaned up", ["anna"]], ["when a wrong clock was early", ["bert"]]])("comes back whole for someone who had written in it all that time: %s", async (_name, who) => {
      await wait(91, ...[a, b].filter(({ id }) => who.includes(id)));
      await draw(c, path, { fromC: {} });
      await settle(c, a, b);
      const d = await world.device("dora");
      await settle(d, a, b, c);
      for (const device of [a, b, c, d]) {
        expect(await shapesOn(device, path)).toEqual(["fromB", "fromC", "i", "s"]);
        expect((await device.vault.readAsset(path, "image-1")).bytes).toEqual(new Uint8Array([1, 2, 3]));
        expect(device.sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
      }
      expect(await seen(d)).toEqual(await seen(a));
    });

    it("comes back also on a computer that had lost its notes in between", async () => {
      await rm(join(a.root, ".foliodraw", "sync"), { recursive: true });
      a = await renewed("anna");
      await settle(a);
      await wait(91, a, b);
      // Nobody deletes what another one uploaded, and that's what it was before.
      expect((await left()).filter((name) => !name.endsWith("/anna.json"))).toEqual([]);
      await draw(c, path, { fromC: {} });
      await settle(c, a, b);
      for (const device of [a, b, c]) {
        expect(await shapesOn(device, path)).toEqual(["fromB", "fromC", "i", "s"]);
        expect(device.sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
      }
    });

    it("comes back whole even if the others emptied their trash", async () => {
      await wait(91, a, b);
      for (const { root } of [a, b]) await rm(join(root, ".foliodraw", "trash"), { recursive: true });
      await draw(c, path, { fromC: {} });
      await settle(c, a, b);
      for (const device of [a, b, c]) {
        expect(await shapesOn(device, path)).toEqual(["fromB", "fromC", "i", "s"]);
        expect((await device.vault.readAsset(path, "image-1")).bytes).toEqual(new Uint8Array([1, 2, 3]));
      }
    });
  });

  it("isn't what an unreadable document means", async () => {
    const text = await readFile(join(b.root, path, "document.json"), "utf8");
    await writeFile(join(b.root, path, "document.json"), "{");
    await settle(b, a);
    expect(await paths(a)).toEqual([path]);
    await writeFile(join(b.root, path, "document.json"), text);
    await settle(b, a);
    expect(await seen(b)).toEqual(await seen(a));
  });
});

describe("what can go wrong", () => {
  /** A storage that fails from a certain step on. */
  function failing(after: number): Storage {
    const real = folderStorage(world.shared);
    const step = () => {
      if (after-- <= 0) throw new Error("the connection is gone");
    };
    return new Proxy(real, { get: (target, name: keyof Storage) => (typeof target[name] !== "function" ? target[name] : (...args: unknown[]) => (name === "watch" || step(), (target[name] as (...args: unknown[]) => unknown)(...args))) });
  }

  it("goes on correctly after it stopped at any step", { timeout: 60_000 }, async () => {
    const path = await a.vault.importPdf("", "Slides", pdf, [size, size]);
    const { pages } = await a.vault.open(path);
    await draw(a, path, { s: {} }, pages[0]!.id);
    await draw(b, await b.vault.createDocument("", "Slides"), { t: {} });
    let steps = 0;
    for (let isDone = false; !isDone; steps++) {
      isDone = true;
      for (const device of [a, b]) {
        const again = await world.device(device.id, failing(steps));
        await again.sync.now();
        if (again.sync.status.state !== "done") isDone = false;
      }
    }
    expect(steps).toBeGreaterThan(5);
    await settle(a, b);
    expect(await paths(a)).toEqual(["Slides 2.folio", "Slides.folio"]);
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("says what's wrong when the storage fails, and changes nothing", async () => {
    const c = await world.device("cleo", failing(0));
    await c.vault.createDocument("", "Notes");
    await c.sync.now();
    expect(c.sync.status).toMatchObject({ state: "problem", problem: expect.stringContaining("the connection is gone") });
    expect(await paths(c)).toEqual(["Notes.folio"]);
  });

  it("stops if the storage was emptied, instead of taking that for a new one", async () => {
    await a.vault.createDocument("", "Notes");
    await settle(a, b);
    await rm(world.shared, { recursive: true });
    await mkdir(world.shared);
    await a.sync.now();
    expect(a.sync.status.state).toBe("problem");
    expect(await readdir(world.shared)).toEqual([]);
    expect(await paths(a)).toEqual(["Notes.folio"]);
  });

  it("skips a damaged page, says so, and takes the next good one", async () => {
    const path = await a.vault.createDocument("", "Notes", "notebook");
    await a.vault.addPage(path, null);
    await settle(a, b);
    // Damaged where it was written, not on its way: everything about it fits together.
    const page = (await a.vault.open(path)).pages[0]!.id;
    const file = join(a.root, path, "pages", `${page}.json`);
    const good = await readFile(file, "utf8");
    const { changeCopy } = await import("./tamper");
    await changeCopy(world.shared, "anna", page, "{ damaged");
    await b.sync.now();
    expect(b.sync.status.damaged).toBe(1);
    expect((await b.vault.open(path)).pages).toHaveLength(2);
    expect(await readFile(join(b.root, path, "pages", `${page}.json`), "utf8")).toBe(good);
    await draw(a, path, { s: {} }, page);
    await changeCopy(world.shared, "anna", page, await readFile(file, "utf8"));
    await settle(b);
    expect(b.sync.status.damaged).toBe(0);
    expect(await seen(b)).toEqual(await seen(a));
  });

  it("comes back to a list of pages that was still on its way", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await a.sync.now();
    const [name] = Object.keys(await contents(world.shared)).filter((name) => name.startsWith("documents/"));
    const text = await readFile(join(world.shared, name!), "utf8");
    await rm(join(world.shared, name!));
    b.sync.start({ quietMs: 10, everyMs: 50 });
    await expect.poll(() => b.sync.status).toMatchObject({ state: "done", waiting: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writeFile(join(world.shared, name!), text);
    await expect.poll(() => paths(b)).toEqual([path]);
  });

  it("stops in the middle when it's told to", async () => {
    await a.vault.importPdf("", "Slides", pdf, [size]);
    const real = folderStorage(world.shared);
    let writes = 0;
    const slow: Storage = { ...real, write: async (...args) => (writes++, await new Promise((resolve) => setTimeout(resolve, 50)), real.write(...args)) };
    const c = await world.device("anna", slow);
    void c.sync.now();
    await expect.poll(() => writes).toBeGreaterThan(0);
    await c.sync.stop();
    expect(writes).toBeLessThan(4);
    expect(c.sync.status.state).toBe("off");
  });

  it("refuses ids, names and folders that lead somewhere else", async () => {
    await a.vault.createDocument("", "Notes");
    await a.sync.now();
    const { changeDocument } = await import("./tamper");
    for (const change of [{ place: { v: { folder: "..", name: "x" }, n: 9, d: "z" } }, { place: { v: { folder: "", name: "../x" }, n: 9, d: "z" } }, { place: { v: { folder: ".foliodraw", name: "x" }, n: 9, d: "z" } }, { id: "../x" }, { pages: { "../x": "0" } }, { assets: { "../x.png": "0" } }, { lists: { "a/b": "0" } }]) {
      await changeDocument(world.shared, "anna", change);
      const c = await world.device(`c${Math.random()}`.replace(".", ""));
      await c.sync.now();
      expect(await paths(c), JSON.stringify(change)).toEqual([]);
      expect(c.sync.status.damaged, JSON.stringify(change)).toBe(1);
      await c.sync.stop();
    }
    expect((await readdir(world.root)).filter((name) => name === "x")).toEqual([]);
  });

  it("gets everything back after this computer lost it all, also what no other one has yet", async () => {
    const path = await a.vault.importPdf("", "Slides", pdf, [size, size]);
    await draw(a, path, { s: {} });
    await a.sync.now();
    const before = await seen(a);
    for (const name of [path, ".foliodraw"]) await rm(join(a.root, name), { recursive: true });
    const uploaded = await writtenAt(world.shared);
    const again = await renewed("anna");
    await again.sync.now();
    expect(await seen(again)).toEqual(before);
    const now = await writtenAt(world.shared);
    expect(Object.keys(now).filter((name) => /^(pages|assets|lists)/.test(name) && now[name] !== uploaded[name])).toEqual([]);
  });

  it("finds out again what it noted about one document", async () => {
    const path = await a.vault.createDocument("", "Notes", "notebook");
    const [first] = (await a.vault.open(path)).pages;
    const [second] = await a.vault.addPage(path, first!.id);
    await settle(a, b);
    await draw(b, path, { fromB: {} });
    await b.sync.now();
    for (const { root } of [a, b]) {
      await rm(join(root, ".foliodraw", "sync", "documents"), { recursive: true });
      await rm(join(root, path, "pages", `${second.head.id}.json`));
    }
    // A new start, as after a power cut.
    const [again, other] = [await world.device("anna"), await world.device("bert")];
    await settle(again, other);
    expect((await again.vault.open(path)).pages).toHaveLength(2);
    expect(await shapesOn(again, path)).toEqual(["fromB"]);
    expect(await seen(other)).toEqual(await seen(again));
  });

  it("starts over if what it noted is gone or damaged", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await draw(a, path, { s: {} });
    await settle(a, b);
    for (const damage of [() => rm(join(a.root, ".foliodraw", "sync"), { recursive: true }), async () => {
      for (const name of await readdir(join(a.root, ".foliodraw", "sync"), { recursive: true })) if (name.endsWith(".json")) await writeFile(join(a.root, ".foliodraw", "sync", name), "{");
    }]) {
      await a.sync.stop();
      await damage();
      const again = (a = await renewed(a.id));
      await draw(again, path, { [`n${Math.random()}`]: {} });
      await settle(again, b);
      expect(await paths(b)).toEqual([path]);
      expect(await seen(b)).toEqual(await seen(again));
    }
  });
});

it("syncs by itself after a change, and when the others changed something", { timeout: 20_000 }, async () => {
  const { watchVault } = await import("../../../src/main/vault/watcher");
  const stop = watchVault(a.vault, () => {}, (paths) => a.sync.touched(paths));
  a.sync.start({ quietMs: 100 });
  b.sync.start({ quietMs: 100 });
  try {
    const path = await a.vault.createDocument("", "Notes");
    await expect.poll(() => paths(b), { timeout: 8000 }).toEqual([path]);
    await draw(a, path, { s: {} });
    await expect.poll(() => shapesOn(b, path), { timeout: 8000 }).toEqual(["s"]);
  } finally {
    stop();
  }
});

it("doesn't say that all is up to date before it has looked", async () => {
  const told: string[] = [];
  const a = await world.device("carl", undefined, ({ state }) => void told.push(state));
  await a.vault.createDocument("", "Test");
  a.sync.start();
  expect(a.sync.status.state).toBe("syncing");
  await expect.poll(() => a.sync.status.state).toBe("done");
  expect(told).toEqual(["syncing", "done"]);
});

describe("what goes wrong around it", () => {
  it("isn't a reason for the other documents to wait", async () => {
    const [one, two] = [await a.vault.createDocument("", "One"), await a.vault.createDocument("", "Two")];
    await settle(a, b);
    await a.vault.trash(one);
    await a.sync.now();
    const trash = b.vault.trash.bind(b.vault);
    b.vault.trash = () => Promise.reject(Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" }));
    await draw(b, two, { s1: {} });
    await settle(b, a);
    expect(await shapesOn(a, two)).toEqual(["s1"]);
    expect(b.sync.status).toMatchObject({ state: "problem", problem: "FolioDraw can't change “One” right now. Maybe another program has it open." });
    b.vault.trash = trash;
    await b.sync.now();
    expect(await paths(b)).toEqual([two]);
    expect(b.sync.status.state).toBe("done");
  });

  it("is told with the name a document has here, not the one it's about to get", async () => {
    const path = await a.vault.createDocument("", "Old name");
    await settle(a, b);
    await a.vault.rename(path, "New name");
    await a.sync.now();
    b.vault.asOnDisk = () => Promise.reject(Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" }));
    await b.sync.now();
    expect(b.sync.status.problem).toBe("FolioDraw can't change “Old name” right now. Maybe another program has it open.");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("may be one that can't be read", async () => {
    const [one, two] = [await a.vault.createDocument("", "One"), await a.vault.createDocument("", "Two")];
    await settle(a, b);
    await chmod(join(a.root, one, "pages"), 0o000);
    await draw(a, two, { s1: {} });
    await settle(a, b);
    expect(a.sync.status.state).toBe("problem");
    await chmod(join(a.root, one, "pages"), 0o755);
    expect(await shapesOn(b, two)).toEqual(["s1"]);
    await settle(a, b);
    expect(a.sync.status.state).toBe("done");
    expect(await paths(b)).toEqual([one, two]);
  });

  it("doesn't keep the window from hearing what came in before", async () => {
    let isBroken = false;
    const real = folderStorage(world.shared);
    const c = await world.device("carl", { ...real, write: (key, content) => (isBroken ? Promise.reject(new Error("gone")) : real.write(key, content)) });
    const path = await a.vault.createDocument("", "Notes");
    await settle(a, c);
    await draw(a, path, { s1: {} });
    await a.sync.now();
    c.changed.length = 0;
    isBroken = true;
    await c.sync.now();
    expect(await shapesOn(c, path)).toEqual(["s1"]);
    expect(c.changed).toContainEqual(expect.stringContaining("/pages/"));
  });

  it("can be a storage that doesn't answer, and it still stops at once", async () => {
    let close = (_error: Error) => {};
    const closed = new Promise<never>((_done, fail) => (close = fail));
    closed.catch(() => {});
    const c = await world.device("carl", { ...folderStorage(world.shared), write: () => closed, close: () => close(new Error("closed")) });
    await c.vault.createDocument("", "Notes");
    const going = c.sync.now();
    await expect.poll(() => c.sync.status.state).toBe("syncing");
    await c.sync.stop();
    await going;
    expect(c.sync.status.state).toBe("off");
  });
});

describe("files that went missing in the storage", () => {
  const DAY = 1;
  const image = { i1: { type: "image", fileId: "img" } };

  it("are brought back by whoever has them, if they don't come by themselves", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await a.vault.addAsset(path, "img", "image/png", new Uint8Array([1, 2, 3]));
    await draw(a, path, image);
    await settle(a, b);
    const gone = Object.keys(await contents(world.shared)).filter((name) => /^(assets|pages)\//.test(name));
    expect(gone).toHaveLength(2);
    for (const name of gone) await rm(join(world.shared, name));
    const c = await world.device("carl");
    await settle(a, b, c);
    expect(c.sync.status.waiting).toBeGreaterThan(0);
    expect(await paths(c)).toEqual([]);
    world.ahead.carl = DAY;
    await settle(c, a, b, c);
    expect(await shapesOn(c, path)).toEqual(["i1"]);
    expect(c.sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
    // And then it's quiet again.
    const before = await writtenAt(world.shared);
    await settle(a, b, c);
    expect(await writtenAt(world.shared)).toEqual(before);
  });

  it("aren't missed if two devices put in the same image with other bytes", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await settle(a, b);
    for (const [device, bytes, id] of [[a, [1, 2, 3], "i1"], [b, [1, 2, 3, 4], "i2"]] as const) {
      await device.vault.addAsset(path, "img", "image/png", new Uint8Array(bytes));
      await draw(device, path, { [id]: { type: "image", fileId: "img" } });
    }
    await settle(a, b);
    const c = await world.device("carl");
    await settle(a, b, c);
    expect(c.sync.status.waiting).toBe(0);
    expect(await shapesOn(c, path)).toEqual(["i1", "i2"]);
  });
});

/** A computer whose disk breaks before it writes a file like this. */
async function dying(before: string) {
  const real = folderStorage(world.shared);
  const last = { isNear: false };
  const device = await world.device("carl", {
    ...real,
    write: async (key, content) => {
      if (last.isNear && key.startsWith(before)) throw new Error("the disk broke");
      await real.write(key, content);
    },
  });
  return { device, last };
}

describe("a computer that broke while it uploaded something", () => {
  let path: string;
  const start = async (before: string) => {
    const { device: c, last } = await dying(before);
    path = await c.vault.createDocument("", "Notes");
    await draw(c, path, { s1: {} });
    await settle(c, a);
    await draw(c, path, { s2: {} });
    last.isNear = true;
    await c.sync.now();
    expect(c.sync.status.state).toBe("problem");
  };
  const quietAfterwards = async (...devices: Device[]) => {
    for (const { id } of devices) world.ahead[id] = (world.ahead[id] ?? 0) + 2;
    await settle(...devices);
    for (const { sync } of devices) expect(sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
    const before = await writtenAt(world.shared);
    await settle(...devices);
    expect(await writtenAt(world.shared)).toEqual(before);
  };

  it("has told the others what's there, even without its last word", async () => {
    await start("devices/");
    await settle(a);
    expect(await shapesOn(a, path)).toEqual(["s1"]); // it has no reason to look again
    await settle(b, a);
    expect(await shapesOn(b, path)).toEqual(["s1", "s2"]);
    expect(await shapesOn(a, path)).toEqual(["s1", "s2"]);
    await quietAfterwards(a, b);
  });

  it("isn't needed for what others have too", async () => {
    await start("documents/");
    await settle(a, b);
    expect(await shapesOn(a, path)).toEqual(["s1"]);
    expect(await paths(b)).toEqual([]);
    expect(b.sync.status.waiting).toBe(1); // perhaps the rest is still on its way
    world.ahead.bert = 1 / 24;
    await settle(b, a, b);
    expect(await shapesOn(b, path)).toEqual(["s1"]);
    await quietAfterwards(a, b);
  });

  it("is heard again if it only took long", async () => {
    await start("documents/");
    await settle(a, b);
    await quietAfterwards(a, b);
    await world.devices.find(({ id }) => id === "carl")!.sync.stop();
    const c = await world.device("carl");
    await settle(c, a, b);
    expect(await shapesOn(a, path)).toEqual(["s1", "s2"]);
    expect(await shapesOn(b, path)).toEqual(["s1", "s2"]);
  });
});

it("takes over a file that comes days later", async () => {
  const path = await a.vault.createDocument("", "Notes");
  await settle(a, b);
  await draw(a, path, { s1: {} });
  const old = await contents(world.shared);
  await a.sync.now();
  const [name] = Object.keys(old).filter((name) => name.startsWith("pages/"));
  const page = await readFile(join(world.shared, name!));
  await writeFile(join(world.shared, name!), old[name!]!); // the folder for syncing hasn't got it yet
  await settle(b);
  expect(b.sync.status.waiting).toBe(1);
  world.ahead.bert = 2;
  await settle(b);
  expect(b.sync.status.waiting).toBe(0);
  await writeFile(join(world.shared, name!), page);
  await settle(b);
  expect(await shapesOn(b, path)).toEqual(["s1"]);
});

describe("a device that isn't the only one with its id", () => {
  it("may also be one without notes: nothing says what it has seen of its own files", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await a.vault.idle();
    await cp(a.root, join(world.root, "backup"), { recursive: true }); // from before its first sync
    await draw(a, path, { s1: {} });
    await settle(a, b);
    await a.sync.stop();
    const back = await world.device("anna", undefined, undefined, "backup");
    await draw(back, path, { s2: {} });
    const before = await contents(world.shared);
    await back.sync.now();
    expect(back.isCopied).toBe(true);
    expect(await contents(world.shared)).toEqual(before);
    await b.vault.trash(path);
    await b.sync.now();
    const again = await world.device("anna-2", undefined, undefined, "backup");
    await settle(again, b);
    expect(await shapesOn(b, path)).toEqual(["s1", "s2"]);
  });

  it("stops before it writes anything", async () => {
    const path = await a.vault.createDocument("", "Notes");
    await settle(a);
    await a.vault.idle();
    await cp(a.root, join(world.root, "copy"), { recursive: true });
    const copy = await world.device("anna", undefined, undefined, "copy");
    await draw(copy, path, { s1: {} });
    await settle(copy);
    await draw(a, path, { s2: {} });
    const before = await contents(world.shared);
    await settle(a);
    expect(a.isCopied).toBe(true);
    expect(await contents(world.shared)).toEqual(before);
    expect(copy.isCopied).toBeUndefined();
  });

  it("isn't meant if only the answer to its own upload got lost", async () => {
    let isLost = false;
    const real = folderStorage(world.shared);
    const c = await world.device("carl", {
      ...real,
      write: async (key, content) => {
        await real.write(key, content);
        if (isLost && key.startsWith("devices/")) throw new Error("the answer got lost");
      },
    });
    const path = await c.vault.createDocument("", "Notes");
    await settle(c);
    await draw(c, path, { s1: {} });
    isLost = true;
    await c.sync.now();
    expect(c.sync.status.state).toBe("problem");
    isLost = false;
    await settle(c, a);
    expect(c.isCopied).toBeUndefined();
    expect(await shapesOn(a, path)).toEqual(["s1"]);
  });
});

describe("a computer that was put back from its backup", () => {
  let path: string;
  let page: string;
  let c: Device;
  /** With a page that it changed once before the backup, and once after it. */
  beforeEach(async () => {
    c = await world.device("carl");
    path = await c.vault.createDocument("", "Notes", "notebook");
    const [first] = (await c.vault.open(path)).pages;
    page = (await c.vault.addPage(path, first!.id))[0]!.head.id;
    await draw(c, path, { s1: {} }, page);
    await settle(c, a);
    await c.vault.idle();
    await cp(c.root, join(world.root, "backup"), { recursive: true });
    await draw(c, path, { s1: { strokeColor: "red" }, s2: {} }, page);
    await settle(c, a);
  });
  const putBack = () => world.device("carl", undefined, undefined, "backup");
  const goOn = async (c: Device) => {
    await settle(c);
    expect(c.isCopied).toBe(true);
    const again = await world.device("carl-2", undefined, undefined, "backup");
    await settle(again, a, again);
    for (const { sync } of [a, again]) expect(sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
    expect(await seen(again)).toEqual(await seen(a));
    return again;
  };
  const shapes = async ({ vault }: Device) => visible((await vault.readPage(path, page)).page);

  it("keeps what was drawn on it before it noticed, also on a page that's deleted by now", async () => {
    await a.vault.changePage(path, page, { deleted: true });
    await settle(a);
    const back = await putBack();
    await draw(back, path, { s3: {} }, page);
    await goOn(back);
    expect((await a.vault.open(path)).pages.map(({ id }) => id)).toContain(page);
    expect(await shapes(a)).toContain("s3");
  });

  it("keeps a shape that was changed on it, also if that's deleted by now", async () => {
    await draw(a, path, { s1: { isDeleted: true } }, page);
    await settle(a);
    const back = await putBack();
    await draw(back, path, { s1: { strokeColor: "blue" } }, page);
    await goOn(back);
    expect(await shapes(a)).toEqual(["s1", "s2"]);
  });

  it("doesn't bring back what the others deleted", async () => {
    await draw(a, path, { s1: { isDeleted: true } }, page);
    await settle(a);
    const again = await goOn(await putBack());
    expect(await shapes(again)).toEqual(["s2"]);
  });

  it("doesn't bring back pages that the others deleted", async () => {
    await a.vault.changePage(path, page, { deleted: true });
    await settle(a);
    const again = await goOn(await putBack());
    expect((await again.vault.open(path)).pages).toHaveLength(1);
  });

  it("doesn't bring back documents that the others deleted", async () => {
    await a.vault.trash(path);
    await settle(a);
    const again = await goOn(await putBack());
    expect(await paths(again)).toEqual([]);
  });

  it("brings back a deleted document if something was drawn in it", async () => {
    await a.vault.trash(path);
    await settle(a);
    const back = await putBack();
    await draw(back, path, { s3: {} }, page);
    await goOn(back);
    expect(await shapes(a)).toContain("s3");
  });
});

it("doesn't claim what another computer uploaded if the vault was copied from there", async () => {
  const path = await a.vault.createDocument("", "Notes", "notebook");
  await draw(a, path, { s0: {} });
  await settle(a);
  await a.vault.idle();
  await cp(a.root, join(world.root, "carl"), { recursive: true });
  const c = await world.device("carl");
  await settle(a, c);
  await draw(a, path, { s1: {} });
  await settle(a, c);
  const d = await world.device("dora");
  await settle(a, c, d);
  expect(d.sync.status.waiting).toBe(0);
});
