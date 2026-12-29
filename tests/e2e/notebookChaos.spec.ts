import { expect, test, type Page } from "@playwright/test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { createNotebook, launchApp, tempDir } from "./app";
import { live, pagesOnDisk, STEP } from "./pages";

/** The same numbers every time, so a failure can be repeated. */
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

const PAGES = 12;
/** Which page every shape on the canvas is on, by the ids of both, and whether it lies above the first or below the last. */
const pagesOnCanvas = (page: Page) =>
  page.evaluate(() => {
    const slots = (window as unknown as { __slots(): { id: string; y: number; height: number }[] }).__slots();
    const [first, last] = [slots[0]!, slots.at(-1)!];
    const pageAt = (y: number) => slots.reduce((best, slot) => (Math.abs(slot.y + slot.height / 2 - y) < Math.abs(best.y + best.height / 2 - y) ? slot : best)).id;
    return Object.fromEntries(window.__excalidraw.getSceneElements().map(({ id, y, height }) => [id, { on: pageAt(y + height / 2), isOutside: y + height / 2 < first.y || y + height / 2 > last.y + last.height }]));
  });
const liveIds = (page: Page) => page.evaluate(() => window.__excalidraw.getSceneElements().map(({ id }) => id));
/** Two frames: Excalidraw has drawn the change and told everyone. */
const settled = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** Adds a shape in the window, moves one by some pages, or deletes one. Each is a step to undo. */
const change = (page: Page, what: "add" | "move" | "delete", id: string, by = 0) =>
  page.evaluate(
    ({ what, id, by }) => {
      const api = window.__excalidraw;
      const { scrollX, scrollY, zoom, height, width } = api.getAppState();
      const elements = api.getSceneElementsIncludingDeleted();
      const base = { type: "rectangle", width: 60, height: 40, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };
      const nonce = () => Math.floor(Math.random() * 2 ** 31);
      const next =
        what === "add"
          ? [...elements, { ...base, id, version: 1, versionNonce: nonce(), x: width / 2 / zoom.value - scrollX + by / 10, y: height / 2 / zoom.value - scrollY + by / 5 }]
          : elements.map((e) => (e.id === id ? { ...e, y: e.y + by, isDeleted: what === "delete", version: e.version + 1, versionNonce: nonce() } : e));
      api.updateScene({ elements: next as never, captureUpdate: "IMMEDIATELY" as never });
    },
    { what, id, by },
  );

for (const seed of (process.env.SEEDS ?? "1,2,3").split(",").map(Number))
  test(`nothing is lost or doubled in a notebook (${seed})`, async () => {
    test.setTimeout(60_000);
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const [vault, userData] = [await tempDir(), await tempDir()];
    const otherDevice = new Vault(vault, "other-device");
    await createNotebook(otherDevice, "Test", PAGES);
    await otherDevice.createDocument("", "Other");
    await writeFile(join(userData, "settings.json"), JSON.stringify({ vault, recent: ["Test.folio"] }));
    const { page, close } = await launchApp({ userData });
    const expected = new Set<string>();
    const log: string[] = [];
    /** Every page a shape was put on by someone. Undo may bring it back to any of them, and to no other. */
    const allowed = new Map<string, Set<string>>();
    /** Shapes outside all pages. When a page comes there, they lie on it, and belong to it from then on. */
    const outside = new Set<string>();
    const allow = async (id: string) => {
      const place = (await pagesOnCanvas(page))[id];
      if (!place) return;
      allowed.set(id, (allowed.get(id) ?? new Set()).add(place.on));
      if (place.isOutside) outside.add(id);
    };
    const checkPages = async () => {
      for (const [id, { on }] of Object.entries(await pagesOnCanvas(page))) {
        if (allowed.has(id) && !outside.has(id)) expect([...allowed.get(id)!], `${id} is on a page nobody put it on\n${log.join("\n")}`).toContain(on);
      }
    };

    for (let step = 0; step < 90; step++) {
      const action = next();
      const mine = (await liveIds(page)).filter((id) => expected.has(id));
      if (action < 0.35 || (action < 0.55 && !mine.length)) {
        await change(page, "add", `mine-${step}`, next() * 4000 - 2000);
        expected.add(`mine-${step}`);
        await allow(`mine-${step}`);
        log.push(`+mine-${step}`);
      } else if (action < 0.48) {
        const id = pick(mine);
        const by = pick([-2, -1, 1, 2]) * STEP;
        await change(page, "move", id, by);
        await allow(id);
        log.push(`${id} by ${by / STEP}`);
      } else if (action < 0.55) {
        const id = pick(mine);
        await change(page, "delete", id);
        expected.delete(id);
        log.push(`-${id}`);
      } else if (action < 0.68) {
        const before = await liveIds(page);
        const key = next() < 0.7 ? "Control+z" : "Control+Shift+z";
        await page.keyboard.press(key);
        await settled(page);
        const after = await liveIds(page);
        const [back, gone] = [after.filter((id) => !before.includes(id)), before.filter((id) => !after.includes(id))];
        for (const id of back) expected.add(id);
        for (const id of gone) expected.delete(id);
        log.push(`${key} +${back} -${gone}`);
        await checkPages();
      } else if (action < 0.84) {
        const to = Math.floor(next() * PAGES);
        await page.evaluate((scrollY) => window.__excalidraw.updateScene({ appState: { scrollY } }), 100 - to * STEP);
        log.push(`look at ${to + 1}`);
      } else if (action < 0.9) {
        // Another program adds a shape to what's on disk.
        const { pages } = await otherDevice.open("Test.folio");
        const file = join(vault, "Test.folio/pages", `${pick(pages).id}.json`);
        const readBefore = readFileSync(file, "utf8");
        const content = JSON.parse(readBefore);
        const id = `outside-${step}`;
        content.elements.push({ id, type: "ellipse", x: 100, y: 100, width: 10, height: 10, version: 1, versionNonce: 1, isDeleted: false });
        writeFileSync(`${vault}/.incoming`, JSON.stringify(content));
        try {
          if (readFileSync(file, "utf8") !== readBefore) continue;
          renameSync(`${vault}/.incoming`, file);
        } catch {
          continue; // Windows: the file is in use
        }
        expected.add(id);
        allowed.set(id, new Set([content.folio.id]));
        log.push(`outside +${id}`);
      } else if (action < 0.96) {
        // Another device's page order arrives.
        const ids = (await otherDevice.open("Test.folio")).pages.map(({ id }) => id);
        const moved = pick(ids);
        const after = pick([null, ...ids.filter((id) => id !== moved)]);
        await otherDevice.movePage("Test.folio", moved, after).catch(() => {});
        log.push(`page ${ids.indexOf(moved) + 1} after ${after ? ids.indexOf(after) + 1 : "nothing"}`);
      } else {
        for (const name of ["Other", "Test"]) {
          await page.evaluate(() => delete (window as { __excalidraw?: unknown }).__excalidraw);
          await page.getByRole("treeitem", { name, exact: true }).click();
          await page.waitForFunction(() => window.__excalidraw);
        }
        log.push("open another and come back");
      }
      if (next() < 0.35) await page.waitForTimeout(next() * 900);
    }
    await close();

    const files = await pagesOnDisk(vault);
    expect(files).toHaveLength(PAGES);
    // If the app closes before the page below is loaded, a shape there is saved with the page above, at a place that reaches down to it.
    for (const [i, file] of files.entries())
      for (const { id, y, height } of live(file)) {
        const under = Math.min(PAGES - 1, Math.max(0, Math.floor((i * STEP + y + height / 2 + 12) / STEP)));
        if (!outside.has(id)) expect([...allowed.get(id)!], `${id} was saved at a place nobody put it\n${log.join("\n")}`).toContain(files[under]!.folio.id);
      }
    expect(files.flatMap((file) => live(file).map(({ id }) => id)).sort(), log.join("\n")).toEqual([...expected].sort());
  });
