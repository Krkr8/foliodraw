import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { folderStorage } from "../../../src/main/sync/folderStorage";
import type { Storage } from "../../../src/main/sync/storage";
import type { PageFile } from "../../../src/shared/types";
import { contents, draw, firstPage, paths, seen, settle, shapesOn, World, writtenAt, type Device } from "./devices";

let world: World;
let a: Device;
let b: Device;
beforeEach(async () => {
  world = await World.create();
  a = await world.device("anna");
  b = await world.device("bert");
});
afterEach(() => world.remove());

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
      a = await world.device("anna");
      await settle(a);
      await wait(91, a, b);
      expect(await left()).toEqual([]);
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
    await settle(a, b);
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
    const again = await world.device("anna");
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
      await damage();
      const again = await world.device("anna");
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
