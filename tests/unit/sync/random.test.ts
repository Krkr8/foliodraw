import { cp, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { folderStorage } from "../../../src/main/sync/folderStorage";
import { driveStorage } from "../../../src/main/sync/driveStorage";
import { Access } from "../../../src/main/sync/google";
import type { Storage } from "../../../src/main/sync/storage";
import { parsePage } from "../../../src/shared/checkPage";
import { random, visible } from "../merging";
import type { FakeGoogle, Fault } from "./google";
import { startGoogle } from "./startGoogle";
import { draw, paths, seen, settle, World, writtenAt, type Device } from "./devices";

/** After a change to sync, run more of them: `SEEDS=200 npx vitest run tests/unit/sync/random`. */
const SEEDS = Number(process.env.SEEDS ?? 15);
const FIRST = Number(process.env.SEED ?? 1);

const NAMES = ["Notes", "notes", "Lecture", "محاضرة"];
const FOLDERS = ["", "Uni", "uni", "Uni/Physics", "Home"];

async function run(seed: number, world: World, google?: FakeGoogle) {
  const { next, below, of } = random(seed);
  // Google has moods of its own, and they don't change what the devices do.
  const moods = random(-seed);
  /** The connection of each device breaks after this many steps. */
  const left: Record<string, number> = {};
  const storage = (id: string): Storage => {
    const real = google ? driveStorage(google.endpoints, new Access(google.endpoints, () => google.newToken(), fetch), { fetch, wait: async () => {} }) : folderStorage(world.shared);
    const step = async <T>(action: () => Promise<T>) => {
      if (left[id]!-- <= 0) throw new Error("the connection is gone");
      return action();
    };
    return {
      devices: () => step(() => real.devices()),
      read: (key) => step(() => real.read(key)),
      fetch: (key, path) => step(() => real.fetch(key, path)),
      write: (key, content) => step(() => real.write(key, content)),
      remove: (key) => step(() => real.remove(key)),
    };
  };
  const devices: Device[] = [];
  for (const id of ["anna", "bert", "cleo"]) devices.push(await world.device(id, storage(id)));

  if (google) {
    google.fault = () => (moods.next() < 0.03 ? moods.of<Fault>(["lost", "answer lost", { status: 503 }, { status: 429 }, "half an answer"]) : undefined);
    google.expire();
  }

  /** Shapes, and where they were drawn. */
  const drawn = new Map<string, string>();
  /** Shapes that someone deleted who could see them, by themselves or with everything around them. */
  const deleted = new Set<string>();
  const log: string[] = [];
  let count = 0;

  /** As the app does it when another computer, or a later state of this one, has the same id. */
  const renew = async () => {
    let isAny = false;
    for (const [at, { isCopied, id, root }] of devices.entries()) {
      if (!isCopied) continue;
      isAny = true;
      const own = `${id.split("-")[0]}-${++count}`;
      world.ahead[own] = world.ahead[id] ?? 0;
      left[own] = left[id]!;
      devices[at] = await world.device(own, storage(own), undefined, basename(root));
      log.push(`${id} is ${own} now`);
    }
    return isAny;
  };
  const again = async (at: number) => {
    const { id, root } = devices[at]!;
    return (devices[at] = await world.device(id, storage(id), undefined, basename(root)));
  };
  const backups: (string | undefined)[] = [];

  const steps = 25 + below(50);
  for (let i = 0; i < steps; i++) {
    if (google) google.lag = moods.next() < 0.3 ? moods.below(10) : 0;
    const at = below(3);
    const device = devices[at]!;
    const { vault } = device;
    const all = await paths(device);
    const what = below(all.length ? 31 : 2);
    const path = all.length ? of(all) : "";
    const say = (text: string) => void log.push(`${device.id}: ${text}`);
    const shapesIn = async (path: string) => {
      const { pages } = await vault.open(path);
      return (await Promise.all(pages.map(async ({ id }) => visible((await vault.readPage(path, id)).page)))).flat();
    };
    if (what === 0) {
      const folder = of(FOLDERS);
      await mkdir(join(device.root, folder), { recursive: true });
      const name = of(NAMES);
      const made = await vault.createDocument(folder, name, next() < 0.5 ? "whiteboard" : "notebook").catch(() => null); // that name is taken
      say(`new ${made}`);
    } else if (what === 1 || what === 2) {
      left[device.id] = next() < 0.4 ? below(20) : Infinity;
      await device.sync.now();
      say(`sync, stops after ${left[device.id]}: ${device.sync.status.state} ${device.sync.status.problem ?? ""}`);
      if (device.sync.status.state === "problem" && device.sync.status.problem !== "the connection is gone" && !google) throw new Error(device.sync.status.problem);
    } else if (what <= 9) {
      const { pages } = await vault.open(path);
      const page = of(pages).id;
      const shown = visible((await vault.readPage(path, page)).page);
      const id = `s${++count}`;
      drawn.set(id, device.root);
      const isImage = next() < 0.2 && !process.env.NOIMG;
      if (isImage) await vault.addAsset(path, id, "image/png", new TextEncoder().encode(id));
      await draw(device, path, { [id]: isImage ? { type: "image", fileId: id } : {}, ...(shown.length && next() < 0.5 && { [of(shown)]: { strokeColor: of(["red", "blue"]), x: below(100) } }) }, page);
      say(`draw ${id} in ${path} ${page.slice(0, 4)}`);
    } else if (what === 10) {
      const { pages } = await vault.open(path);
      const page = of(pages).id;
      const shown = visible((await vault.readPage(path, page)).page);
      if (!shown.length) continue;
      const id = of(shown);
      deleted.add(id);
      await draw(device, path, { [id]: { isDeleted: true } }, page);
      say(`erase ${id}`);
    } else if (what <= 13) {
      const { document, pages } = await vault.open(path);
      if (!document.notebook) continue;
      if (what === 11) await vault.addPage(path, of(pages).id);
      else if (what === 12) await vault.movePage(path, of(pages).id, pages.length > 1 && next() < 0.5 ? of(pages).id : null);
      else if (pages.length > 1) {
        const page = of(pages).id;
        for (const id of visible((await vault.readPage(path, page)).page)) deleted.add(id);
        await vault.changePage(path, page, { deleted: true });
      }
      say(`pages of ${path}: ${what}`);
    } else if (what === 14) {
      if ((await vault.open(path)).document.notebook) await vault.changeNotebook(path, { side: of(["left", "right"]), paper: of(["grid", "lines", "dots"]) });
    } else if (what <= 16) say(`${path} -> ${await vault.rename(path, of(NAMES)).catch(() => "taken")}`);
    else if (what <= 18) {
      const folder = of(FOLDERS);
      await mkdir(join(device.root, folder), { recursive: true });
      say(`${path} -> ${await vault.move(path, folder).catch(() => "taken")}`);
    } else if (what === 19) {
      const folders = (await readdir(device.root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.endsWith(".folio"));
      if (folders.length) say(`folder ${await vault.rename(of(folders).name, of(["Uni", "Home", "Work"])).catch(() => "taken")}`);
    } else if (what === 20) {
      for (const id of await shapesIn(path)) deleted.add(id);
      await vault.trash(path);
      say(`trash ${path}`);
    } else if (what === 21) {
      const trash = join(device.root, ".foliodraw", "trash");
      const gone = (await readdir(trash, { recursive: true }).catch(() => [])).filter((name) => name.endsWith(".folio"));
      if (!gone.length) continue;
      const from = of(gone.sort());
      const back = `Back ${i} ${basename(from)}`;
      const { id } = JSON.parse(await readFile(join(trash, from, "document.json"), "utf8"));
      if (await vault.pathOf(id)) continue; // it's there already
      await rename(join(trash, from), join(device.root, back));
      say(`back ${back}`);
    } else if (what === 22) {
      await again(at);
      say("restart");
    } else if (what === 27) {
      // Long enough for whatever is in the trash to leave the storage.
      world.ahead[device.id] = (world.ahead[device.id] ?? 0) + (process.env.NODAYS ? 0 : 100);
      say("100 days");
    } else if (what === 28 || (what === 29 && !backups[at])) {
      await vault.idle();
      backups[at] = join(world.root, `backup-${i}`);
      await cp(device.root, backups[at]!, { recursive: true });
      say("backup");
    } else if (what >= 29) {
      if (!backups[at]) continue;
      // What was never sent is lost with the disk, and that's nobody's fault.
      left[device.id] = Infinity;
      for (let tries = 0; tries < 5 && device.sync.status.state !== "done" && !device.isCopied; tries++) await device.sync.now();
      await device.sync.now();
      if (device.isCopied || device.sync.status.state !== "done") continue;
      await device.sync.stop();
      await vault.idle();
      await rm(device.root, { recursive: true });
      await cp(backups[at]!, device.root, { recursive: true });
      google?.catchUp(); // that takes longer than Google needs
      await again(at);
      say("the backup is put back");
    } else if (what >= 24) {
      // While it syncs, something else happens.
      left[device.id] = next() < 0.3 ? below(20) : Infinity;
      const { pages } = await vault.open(path);
      const page = of(pages).id;
      const going = device.sync.now();
      for (let turns = below(30); turns > 0; turns--) await new Promise(setImmediate);
      const id = `s${++count}`;
      const other = below(4);
      if (other <= 1) await draw(device, path, { [id]: {} }, page).then(() => void drawn.set(id, device.root), () => {}); // it may have been moved
      else if (other === 2) await vault.rename(path, of(NAMES)).catch(() => {});
      else {
        const { id } = (await vault.open(path)).document;
        await vault.trash(path).catch(() => {});
        // What came in just before that went with it.
        const from = await vault.inTrash(id);
        for (const name of from ? await readdir(join(from, "pages")) : []) if (name.endsWith(".json") && !name.startsWith(".")) for (const id of visible(parsePage(await readFile(join(from!, "pages", name), "utf8")))) deleted.add(id);
      }
      await going;
      say(`sync, stops after ${left[device.id]}, and ${["draw", "draw", "rename", "trash"][other]} ${path} ${id}`);
    } else if (next() < 0.6) {
      await device.sync.stop();
      await rm(join(device.root, ".foliodraw", "sync"), { recursive: true, force: true });
      await again(at);
      say("notes lost");
    }
    await renew();
  }

  try {
    // Sometimes a computer breaks while it uploads something, and never comes back.
    let broken: Device | undefined;
    if (moods.next() < 0.3) {
      broken = devices.splice(moods.below(3), 1)[0]!;
      left[broken.id] = moods.below(25);
      await broken.sync.now();
      await broken.sync.stop();
      log.push(`${broken.id} broke`);
    }
    for (const { id } of devices) left[id] = Infinity;
    if (google) {
      google.fault = () => undefined;
      google.lag = 0;
      await settle(...devices);
    }
    do await settle(...devices);
    while (await renew());
    await settle(...devices);
    // Under an id that's gone, something can have been left half done too.
    if (broken || devices.some(({ id }) => id.includes("-"))) {
      for (const days of [1 / 24, 2]) {
        for (const { id } of devices) world.ahead[id] = (world.ahead[id] ?? 0) + days;
        await settle(...devices);
      }
    }
    for (const { sync } of devices) expect(sync.status).toEqual({ state: "done", waiting: 0, damaged: 0 });
    const versions = () => google?.versions() ?? writtenAt(world.shared);
    const written = await versions();
    await settle(...devices);
    expect(await versions(), "nothing more to say").toEqual(written);
    // On Windows, each device can have a folder with other capitals.
    const isLoose = await devices[0]!.vault.ignoresCapitals();
    const [first, ...others] = await Promise.all(devices.map(async (device) => Object.fromEntries(Object.entries(await seen(device)).map(([path, document]) => [isLoose ? path.toLowerCase() : path, document]))));
    for (const other of others) expect(other, "the same everywhere").toEqual(first);
    for (const { vault, id } of devices) {
      for (const path of await paths({ vault } as Device)) {
        for (const page of (await vault.open(path)).pages) {
          for (const shape of (await vault.readPage(path, page.id)).page.elements) {
            if (!shape.isDeleted && shape.type === "image") expect(new TextDecoder().decode((await vault.readAsset(path, shape.fileId!)).bytes), `an image on ${id}`).toBe(shape.fileId);
          }
        }
      }
    }
    const there = new Set(Object.values(first as Record<string, { pages: Parameters<typeof visible>[0][] }>).flatMap(({ pages }) => pages.flatMap(visible)));
    expect([...drawn].filter(([id, root]) => root !== broken?.root && !there.has(id) && !deleted.has(id)).map(([id]) => id), "nothing lost").toEqual([]);
  } catch (error) {
    if (process.env.LOG) console.log(await Promise.all(devices.map(async (device) => [device.id, device.sync.status, await paths(device)])));
    throw new Error(`${(error as Error).message}\n${log.join("\n")}`, { cause: error });
  }
}

const WAYS = process.env.WAY ? [process.env.WAY] : ["a folder", "Google Drive"];
it.each(WAYS)(`ends with the same documents on three devices, ${SEEDS} times, through %s`, { timeout: 1_200_000 }, async (way) => {
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
    const world = await World.create();
    try {
      await run(seed, world, way === "Google Drive" ? await startGoogle() : undefined);
    } catch (error) {
      throw new Error(`Seed ${seed}: ${(error as Error).message}`, { cause: error });
    } finally {
      await world.remove();
    }
  }
});
