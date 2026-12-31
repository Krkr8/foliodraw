import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { History } from "../../../src/main/vault/history";
import { Vault } from "../../../src/main/vault/vault";
import type { PageFile } from "../../../src/shared/types";
import { openFirst } from "./openFirst";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
let root: string;
let time: number;
const now = () => time;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "foliodraw-history-"));
  time = new Date(2026, 5, 15, 12).getTime();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const page = (n: number, id = "page-1") =>
  ({
    type: "excalidraw",
    folio: { id, docId: "doc", position: { v: "a0", n: 1, d: "d" }, deleted: { v: false, n: 1, d: "d" } },
    elements: [{ id: "a", type: "rectangle", version: n }],
    appState: { viewBackgroundColor: "#ffffff" },
  }) as unknown as PageFile;
const versions = async (history: History) => (await Promise.all((await history.list("page-1")).map(({ id }) => history.read("page-1", id)))).map((p) => p.elements[0]!.version);

describe("History", () => {
  it("lists versions, the newest first, and reads them back", async () => {
    const history = new History(root, now);
    await history.record(page(1));
    time += MINUTE;
    await history.record(page(2));
    expect((await history.list("page-1")).map((v) => v.time)).toEqual([time, time - MINUTE]);
    expect(await versions(history)).toEqual([2, 1]);
  });
  it("marks a version that lost against another device's, also if it was there before", async () => {
    const history = new History(root, now);
    await history.record(page(1));
    await history.record(page(1), true);
    await history.record(page(1), true);
    await history.record(page(1));
    expect((await new History(root, now).list("page-1")).map(({ isConflict }) => !!isConflict)).toEqual([true, false]);
    expect(await versions(new History(root, now))).toEqual([1, 1]);
    time += 91 * DAY;
    await history.record(page(2));
    await history.prune();
    expect(await versions(history)).toEqual([2]);
  });
  it("doesn't record the same content twice, also after a restart", async () => {
    await new History(root, now).record(page(1));
    time += MINUTE;
    await new History(root, now).record(page(1));
    expect(await new History(root, now).list("page-1")).toHaveLength(1);
  });
  it("records at most every 10 minutes while a page changes", async () => {
    const history = new History(root, now);
    await history.record(page(0));
    for (let minute = 1; minute <= 25; minute++) {
      time += MINUTE;
      await history.recordNowAndThen(page(minute));
    }
    expect(await versions(history)).toEqual([20, 10, 0]);
  });
  it("keeps the last day completely, then one version a day for 90 days", async () => {
    const history = new History(root, now);
    const start = time;
    let n = 0;
    for (const daysAgo of [100, 91, 50, 3]) {
      for (const hour of [1, 2]) {
        time = start - daysAgo * DAY + hour * 60 * MINUTE;
        await history.record(page(++n));
      }
    }
    for (const hoursAgo of [20, 10, 1]) {
      time = start - hoursAgo * 60 * MINUTE;
      await history.record(page(++n));
    }
    time = start;
    await history.prune();
    expect(await versions(history)).toEqual([11, 10, 9, 8, 6]);
  });
  it("always keeps the newest version", async () => {
    const history = new History(root, now);
    await history.record(page(1));
    time += 365 * DAY;
    await history.prune();
    expect(await versions(history)).toEqual([1]);
  });
  it("refuses ids that are paths", async () => {
    await expect(new History(root, now).read("../x", "1")).rejects.toThrow();
    await expect(new History(root, now).read("page-1", "../1")).rejects.toThrow();
  });
});

describe("a vault's history", () => {
  const setup = async () => {
    const vault = new Vault(root, "device-1", now);
    const path = await vault.createDocument("", "Ideas");
    const { page: first } = await openFirst(vault, path);
    await vault.idle();
    const file = join(root, path, "pages", `${first.folio.id}.json`);
    const change = (background: string) => vault.writePage(path, { ...first, appState: { viewBackgroundColor: background } });
    return { vault, path, first, file, change };
  };

  it("records a page when it's opened, and now and then while it changes", async () => {
    const { vault, path, first, change } = await setup();
    await change("#111111");
    expect(await vault.versions(first.folio.id)).toHaveLength(1);
    time += 11 * MINUTE;
    await change("#222222");
    expect(await vault.versions(first.folio.id)).toHaveLength(2);
    await change("#333333");
    await openFirst(vault, path);
    const [newest] = await vault.versions(first.folio.id);
    expect((await vault.readVersion(first.folio.id, newest!.id)).appState.viewBackgroundColor).toBe("#333333");
  });

  it("opens the last good version of a damaged page and keeps the damaged file", async () => {
    const { vault, path, first, file, change } = await setup();
    await change("#111111");
    time += 11 * MINUTE;
    await change("#222222");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.slice(0, text.length / 2));
    const opened = await openFirst(vault, path);
    expect(opened.recovered).toBe(true);
    expect(opened.page.appState.viewBackgroundColor).toBe("#222222");
    const damaged = (await readdir(join(root, path, "pages"))).filter((name) => name.includes(".damaged-"));
    expect(damaged).toHaveLength(1);
    expect(await readFile(join(root, path, "pages", damaged[0]!), "utf8")).toBe(text.slice(0, text.length / 2));
    const again = await openFirst(vault, path);
    expect(again.recovered).toBe(false);
    expect(again.page.folio.id).toBe(first.folio.id);
    await vault.idle();
  });

  it("leaves a damaged page alone when there is no earlier version", async () => {
    const { path, file } = await setup();
    await rm(join(root, ".foliodraw/history"), { recursive: true });
    await writeFile(file, "");
    await expect(new Vault(root, "device-1", now).open(path)).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("");
  });

  it("waits for a page another program is still writing", async () => {
    const { vault, path, file } = await setup();
    const text = await readFile(file, "utf8");
    await writeFile(file, text.slice(0, 20));
    setTimeout(() => void writeFile(file, text), 100);
    expect((await openFirst(vault, path)).recovered).toBe(false);
    await vault.idle();
  });
});
