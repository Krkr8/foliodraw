import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync, type Sync } from "../../../src/main/sync/engine";
import { folderStorage } from "../../../src/main/sync/folderStorage";
import type { Storage } from "../../../src/main/sync/storage";
import { deviceNumber } from "../../../src/main/settings";
import { Vault } from "../../../src/main/vault/vault";
import type { SyncStatus } from "../../../src/shared/sync";
import type { PageFile } from "../../../src/shared/types";
import { edit, visible } from "../merging";

/*
 * Computers with a vault each and one folder between them, all in a temporary
 * place.
 */

export interface Device {
  id: string;
  root: string;
  vault: Vault;
  sync: Sync;
  /** What the window was told. */
  changed: string[];
  /** Another computer has its id. */
  isCopied?: true;
}

export class World {
  readonly devices: Device[] = [];
  /** How many days the clock of each device is ahead. */
  readonly ahead: Record<string, number> = {};
  private constructor(readonly root: string) {}

  static async create(): Promise<World> {
    return new World(await mkdtemp(join(tmpdir(), "foliodraw-sync-")));
  }

  get shared(): string {
    return join(this.root, "shared");
  }

  /** `at` is its folder, if it isn't called like the device. */
  async device(id: string, storage?: Storage, onStatus?: (status: SyncStatus) => void, at = id): Promise<Device> {
    const root = join(this.root, at);
    await mkdir(root, { recursive: true });
    await mkdir(this.shared, { recursive: true });
    const changed: string[] = [];
    const vault = new Vault(root, id);
    const device: Device = { id, root, vault, changed, sync: createSync(vault, storage ?? folderStorage(this.shared), id, { changed: (paths) => void changed.push(...paths), copied: () => void (device.isCopied = true), now: () => Date.now() + (this.ahead[id] ?? 0) * 86_400_000, ...(onStatus && { onStatus }) }) };
    this.devices.push(device);
    return device;
  }

  async remove() {
    for (const { vault, sync } of this.devices) await sync.stop().then(() => vault.idle());
    await rm(this.root, { recursive: true, force: true });
  }
}

/** Syncs one device after the other, until everyone knows everything. */
export async function settle(...devices: Device[]) {
  for (let i = 0; i < 3; i++) for (const { sync } of devices) await sync.now();
}

/** The paths of all documents. */
export async function paths({ vault }: Device): Promise<string[]> {
  return [...(await vault.documents()).paths.values()].flat().sort();
}

export async function firstPage({ vault }: Device, path: string) {
  const { pages } = await vault.open(path);
  return vault.readPage(path, pages[0]!.id);
}

/** Changes shapes on a page, by default on the first one. */
export async function draw(device: Device, path: string, changes: Record<string, object>, pageId?: string) {
  const id = pageId ?? (await device.vault.open(path)).pages[0]!.id;
  const { page, rev } = await device.vault.readPage(path, id);
  const result = await device.vault.writePage(path, edit(page, deviceNumber(device.id), changes), rev);
  if ("conflict" in result) throw new Error("conflict");
}

export const shapesOn = async (device: Device, path: string) => visible((await firstPage(device, path)).page);

/** Every file in a folder with what's in it, without FolioDraw's own ones. */
export async function contents(root: string, folder = ""): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) Object.assign(found, await contents(root, path));
    else found[path] = await readFile(join(root, path), "utf8");
  }
  return found;
}

/** What a person would see: documents by path, their pages in order and what's on them. */
export async function seen(device: Device) {
  const documents: Record<string, unknown> = {};
  for (const path of await paths(device)) {
    const { document, pages, skipped, unreadable } = await device.vault.open(path);
    documents[path] = {
      document,
      skipped,
      unreadable,
      pages: await Promise.all(pages.map(async ({ id }): Promise<PageFile> => (await device.vault.readPage(path, id)).page)),
      deleted: (await device.vault.deletedPages(path)).map(({ head }) => head.id).sort(),
    };
  }
  return documents;
}

/** When each file in the storage was written last. */
export async function writtenAt(root: string): Promise<Record<string, number>> {
  const names = Object.keys(await contents(root));
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, (await stat(join(root, name))).mtimeMs] as const)));
}
