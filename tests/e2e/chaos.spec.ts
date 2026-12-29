import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { launchApp, tempDir } from "./app";

/** The same numbers every time, so a failure can be repeated. */
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

/** Adds a shape the way a person's next stroke would arrive, without waiting for anything. */
const add = (page: Page, id: string) =>
  page.evaluate((id) => {
    const base = { type: "rectangle", x: Math.random() * 600, y: Math.random() * 400, width: 60, height: 40, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };
    const api = window.__excalidraw;
    api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), { ...base, id }] as never });
  }, id);

/**
 * What a careful program does: tries again while Windows says the file is in
 * use, but not over content it hasn't seen.
 */
function replace(from: string, to: string, expected: string): boolean {
  for (let tries = 0; tries < 200; tries++) {
    if (readFileSync(to, "utf8") !== expected) return false;
    try {
      renameSync(from, to);
      return true;
    } catch (error) {
      if (!["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  return false;
}

for (const seed of (process.env.SEEDS ?? "1,2").split(",").map(Number))
  test(`nothing is lost in a hurry (${seed})`, async () => {
    test.setTimeout(60_000);
    const next = random(seed);
    const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]!;
    const [vault, userData] = [await tempDir(), await tempDir()];
    const files = new Vault(vault, "test-device");
    const documents: { id: string; name: string; shapes: string[] }[] = [];
    for (const name of ["A", "B", "C"]) {
      const { document } = await files.open(await files.createDocument("", name));
      documents.push({ id: document.id, name, shapes: [] });
    }
    await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["A.folio"] }));
    const { page, close } = await launchApp({ userData });
    let open = documents[0]!;
    const item = (name: string) => page.getByRole("treeitem", { name, exact: true });
    const pageFile = (name: string) => {
      const folder = join(vault, `${name}.folio/pages`);
      return join(folder, readdirSync(folder).find((file) => /^[\w-]+\.json$/.test(file))!);
    };
    const log: string[] = [];

    for (let step = 0; step < 60; step++) {
      const action = next();
      if (action < 0.5) {
        const id = `mine-${step}`;
        await add(page, id);
        open.shapes.push(id);
        log.push(`${open.name} +${id}`);
      } else if (action < 0.75) {
        const to = pick(documents.filter((document) => document !== open));
        await page.evaluate(() => delete (window as { __excalidraw?: unknown }).__excalidraw);
        await item(to.name).click();
        await page.waitForFunction(() => window.__excalidraw);
        open = to;
        log.push(`open ${to.name}`);
      } else if (action < 0.85) {
        const name = `N${step}`;
        log.push(`rename ${open.name} to ${name}`);
        await item(open.name).focus();
        await page.keyboard.press("F2");
        await page.keyboard.type(name);
        await page.keyboard.press("Enter");
        await expect(item(name)).toBeVisible();
        open.name = name;
      } else if (action < 0.95) {
        // Another program adds a shape to what's on disk.
        const document = pick(documents);
        const id = `outside-${step}`;
        const file = pageFile(document.name);
        const readBefore = readFileSync(file, "utf8");
        const content = JSON.parse(readBefore);
        content.elements.push({ id, type: "ellipse", x: 0, y: 0, width: 10, height: 10, version: 1, versionNonce: 1, isDeleted: false });
        writeFileSync(`${vault}/.incoming`, JSON.stringify(content));
        if (!replace(`${vault}/.incoming`, file, readBefore)) continue;
        document.shapes.push(id);
        log.push(`${document.name} +${id}`);
      } else if (process.platform !== "win32") {
        const document = pick(documents);
        const name = `O${step}`;
        renameSync(join(vault, `${document.name}.folio`), join(vault, `${name}.folio`));
        log.push(`outside rename ${document.name} to ${name}`);
        document.name = name;
        await expect(item(name)).toBeVisible();
      }
      if (next() < 0.3) await page.waitForTimeout(next() * 1500);
    }
    await close();

    const live = (name: string) => (JSON.parse(readFileSync(pageFile(name), "utf8")).elements as { id: string; isDeleted: boolean }[]).filter((e) => !e.isDeleted).map((e) => e.id);
    for (const { name, shapes } of documents) expect(live(name).sort(), log.join("\n")).toEqual([...shapes].sort());
    expect(readdirSync(vault).filter((name) => name.endsWith(".folio"))).toHaveLength(3);
  });
