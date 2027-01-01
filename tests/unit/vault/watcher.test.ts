import { cp, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it, onTestFinished } from "vitest";
import { Vault } from "../../../src/main/vault/vault";
import { watchVault } from "../../../src/main/vault/watcher";
import { openFirst } from "./openFirst";

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "foliodraw-watch-"));
  const vault = new Vault(root, "device-1");
  const path = await vault.createDocument("", "Ideas");
  await wait(100);
  const seen: string[][] = [];
  const any: string[] = [];
  const stop = watchVault(vault, (paths) => seen.push(paths), (paths) => void any.push(...paths));
  onTestFinished(async () => {
    stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await wait(300);
  seen.length = any.length = 0;
  const { page } = await openFirst(vault, path);
  await vault.idle();
  return { root, vault, path, page, seen, any, pagePath: `${path}/pages/${page.folio.id}.json` };
}

it("doesn't report pages FolioDraw saved itself", async () => {
  const { vault, path, page, seen } = await setup();
  await vault.writePage(path, { ...page, appState: { viewBackgroundColor: "#eeeeee" } });
  await wait(600);
  expect(seen.flat()).toEqual([]);
});

it("tells nobody that a folder changed because of a file that's only there for a moment", async () => {
  const { root, path, seen, any } = await setup();
  const folder = join(root, path, "pages");
  await writeFile(join(folder, ".half-written.tmp"), "");
  await rm(join(folder, ".half-written.tmp"));
  await utimes(folder, new Date(), new Date()); // Linux says it only then
  await wait(600);
  expect([...seen.flat(), ...any]).toEqual([]);
});

it("reports a page changed by something else, right after our own save", async () => {
  const { root, vault, path, page, seen, pagePath } = await setup();
  await vault.writePage(path, page);
  const text = await readFile(join(root, pagePath), "utf8");
  await writeFile(join(root, pagePath), text.replace("#ffffff", "#000000"));
  await expect.poll(() => seen.flat(), { timeout: 2000 }).toContain(pagePath);
});

it("reports a document copied in from outside", async () => {
  const { root, path, seen } = await setup();
  await cp(join(root, path), join(root, "Copy.folio"), { recursive: true });
  await expect.poll(() => seen.flat().some((changed) => changed.startsWith("Copy.folio")), { timeout: 2000 }).toBe(true);
  expect(seen.flat().some((changed) => changed.split("/").some((part) => part.startsWith(".")))).toBe(false);
});
