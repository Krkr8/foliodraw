import { chmod, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deviceIn, SettingsStore } from "../../../src/main/settings";
import { Account } from "../../../src/main/sync/account";
import { folderStorage } from "../../../src/main/sync/folderStorage";
import { SyncHolder } from "../../../src/main/sync/holder";
import { Vault } from "../../../src/main/vault/vault";
import type { SyncView } from "../../../src/shared/sync";
import { contents, draw, paths, shapesOn, World, type Device } from "./devices";

let world: World;
const open: SyncHolder[] = [];
beforeEach(async () => void (world = await World.create()));
afterEach(async () => {
  for (const holder of open.splice(0)) await holder.off();
  await world.remove();
});

/** Nothing happens by itself. */
const NEVER = { quietMs: 1e8, latestMs: 1e8, everyMs: 1e8 };

/** A computer with its settings and one vault, as the app has them. */
async function computer(name: string, { root = join(world.root, name), settings = join(world.root, `${name}.json`) } = {}) {
  await mkdir(root, { recursive: true });
  const store = new SettingsStore(settings);
  const views: SyncView[] = [];
  const numbers: string[] = [];
  const account = new Account(join(world.root, `${name}-google.json`), { encrypt: async () => null, decrypt: async () => "" });
  const holder = new SyncHolder(store, { endpoints: { clientId: "", auth: "", token: "", api: "" }, account, fetch, open: () => {} }, { onView: (view) => void views.push(view), onDevice: (id) => void numbers.push(id) }, NEVER);
  open.push(holder);
  const vault = new Vault(root, deviceIn(store.get().deviceId, root));
  holder.attach(vault);
  return { holder, store, root, vault, views, numbers, get id() { return vault.deviceId; } };
}
type Computer = Awaited<ReturnType<typeof computer>>;
const as = ({ vault, root, id }: Computer) => ({ id, root, vault }) as Device;
const folder = async (name: string) => {
  const path = join(world.root, name);
  await mkdir(path, { recursive: true });
  return path;
};
/** Until nobody has anything to say any more. */
async function settle(...computers: (Computer | Device)[]) {
  for (let i = 0; i < 4; i++) for (const one of computers) await ("holder" in one ? one.holder.now() : one.sync.now());
}

describe("the place for syncing", () => {
  it("can be changed there and back, and nobody misses what was written meanwhile", async () => {
    const [one, two] = [await folder("one"), await folder("two")];
    const a = await computer("a");
    const b = await world.device("bert", folderStorage(one));
    const all = await Promise.all(["A", "B", "C"].map((name) => a.vault.createDocument("", name)));
    for (const path of all) await draw(as(a), path, { s1: {} });
    await a.holder.use(one);
    await settle(a, b);
    await a.holder.use(two);
    for (const path of all) await draw(as(a), path, { s2: {} });
    await settle(a);
    await a.holder.use(one);
    await settle(a, b);
    for (const path of all) expect(await shapesOn(b, path)).toEqual(["s1", "s2"]);
  });

  it("can be turned off and on again, and the computer stays the same one", async () => {
    const one = await folder("one");
    const a = await computer("a");
    const b = await world.device("bert", folderStorage(one));
    const path = await a.vault.createDocument("", "Notes");
    await a.holder.use(one);
    await settle(a, b);
    const { id } = a;
    await a.holder.off();
    await draw(as(a), path, { s1: {} });
    await draw(b, path, { s2: {} });
    await settle(b);
    await a.holder.use(one);
    await settle(a, b);
    expect(a.id).toBe(id);
    for (const device of [as(a), b]) expect(await shapesOn(device, path)).toEqual(["s1", "s2"]);
  });

  it("stays the old one if the new one can't be used", async () => {
    const [one, other] = [await folder("one"), await folder("other")];
    const a = await computer("a");
    await a.holder.use(one);
    await writeFile(join(other, "file"), ""); // no folder can be made in a file, on any system
    await expect(a.holder.use(join(other, "file", "FolioDraw sync"))).rejects.toThrow(/this folder/);
    expect(a.holder.view()).toMatchObject({ way: "folder", folder: one });
    await a.vault.createDocument("", "Notes");
    await settle(a);
    expect(a.holder.view().status.state).toBe("done");
    expect(await readdir(join(one, "documents"))).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("isn't a folder that can only be read", async () => {
    const locked = await folder("locked");
    await chmod(locked, 0o555);
    const a = await computer("a");
    await expect(a.holder.use(locked)).rejects.toThrow("FolioDraw may not write to this folder.");
    expect(a.holder.view().way).toBeNull();
    await chmod(locked, 0o755);
  });

  it("is recognized before everything has arrived there", async () => {
    const [one, half] = [await folder("one"), await folder("half")];
    const [a, b] = [await computer("a"), await computer("b")];
    await a.vault.createDocument("", "Notes");
    await a.holder.use(one);
    await settle(a);
    for (const name of ["documents", "pages"]) await cp(join(one, name), join(half, name), { recursive: true });
    expect(await b.holder.preview(half)).toMatchObject({ folder: half });
    // A folder of the user's own isn't.
    const own = await folder("own");
    for (const name of ["documents", "photos"]) await mkdir(join(own, name));
    expect(await b.holder.preview(own)).toMatchObject({ folder: join(own, "FolioDraw sync") });
  });

  it("isn't used for another vault that was opened in that moment", async () => {
    const one = await folder("one");
    const b = await world.device("bert", folderStorage(one));
    await b.vault.createDocument("", "Theirs");
    await b.sync.now();
    const a = await computer("a");
    const other = new Vault(await folder("other"), "other");
    const going = a.holder.use(one);
    a.holder.attach(other);
    await expect(going).rejects.toThrow(/another vault/);
    await a.holder.now();
    expect(await paths({ vault: other } as Device)).toEqual([]);
    expect(a.holder.view().way).toBeNull();
  });
});

describe("a computer that isn't the one it was", () => {
  it("gets back what it wrote after its backup", async () => {
    const shared = await folder("shared");
    let a = await computer("a");
    const path = await a.vault.createDocument("", "Notes");
    await draw(as(a), path, { s0: {} });
    await a.holder.use(shared);
    await settle(a);
    await a.vault.idle();
    const backup = join(world.root, "backup");
    await cp(a.root, backup, { recursive: true });
    await draw(as(a), path, { s1: {} });
    await a.vault.createDocument("", "Later");
    await settle(a);
    await a.holder.finish();
    await rm(a.root, { recursive: true });
    await cp(backup, a.root, { recursive: true });

    a = await computer("a");
    await draw(as(a), path, { s2: {} });
    await settle(a);
    expect(await paths(as(a))).toEqual(["Later.folio", "Notes.folio"]);
    expect(await shapesOn(as(a), path)).toEqual(["s0", "s1", "s2"]);
    const b = await world.device("bert", folderStorage(shared));
    await settle(b, a);
    expect(await shapesOn(b, path)).toEqual(["s0", "s1", "s2"]);
  });

  it("gets an id of its own if it's a copy of another computer", async () => {
    const shared = await folder("shared");
    const a = await computer("a");
    const path = await a.vault.createDocument("", "Notes");
    await draw(as(a), path, { s0: {} });
    await a.holder.use(shared);
    await settle(a);
    await a.vault.idle();
    // The vault is at the same place there, which can't be had twice here. So the id is taken over by hand.
    const root = join(world.root, "copy");
    await cp(a.root, root, { recursive: true });
    await cp(join(world.root, "a.json"), join(world.root, "copy.json"));
    const copy = await computer("copy", { root });
    copy.vault.deviceId = a.id;
    copy.store.set({ sync: { vault: root, folder: shared } });
    copy.holder.attach(copy.vault);
    await draw(as(a), path, { s1: {} });
    await draw(as(copy), path, { s2: {} });
    await settle(a, copy);
    expect(new Set([a.id, copy.id]).size).toBe(2);
    expect(copy.numbers).toEqual([copy.id]); // the window has to know
    for (const one of [a, copy]) expect(await shapesOn(as(one), path)).toEqual(["s0", "s1", "s2"]);
    expect(await readdir(join(shared, "devices"))).toHaveLength(2);
  });

  it("can have two vaults with the same documents, one after the other", async () => {
    const shared = await folder("shared");
    const x = await computer("x");
    const path = await x.vault.createDocument("", "Notes");
    await draw(as(x), path, { s0: {} });
    await x.holder.use(shared);
    await settle(x);
    await x.holder.off();
    const y = await computer("y", { settings: join(world.root, "x.json") });
    await y.holder.use(shared);
    await settle(y);
    await draw(as(y), path, { y1: {} });
    await settle(y);
    await y.holder.off();
    await draw(as(x), path, { x1: {} });
    await x.holder.use(shared);
    await settle(x);
    expect(await shapesOn(as(x), path)).toEqual(["s0", "x1", "y1"]);
  });
});

it("says that it's off when it's off", async () => {
  const a = await computer("a");
  await a.holder.use(await folder("one"));
  await settle(a);
  await a.holder.off();
  expect(a.views.at(-1)).toMatchObject({ way: null, status: { state: "off" } });
  expect(Object.keys(await contents(join(world.root, "one")))).toHaveLength(1);
});
