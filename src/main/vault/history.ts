import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { parsePage } from "../../shared/checkPage";
import type { PageFile, Version } from "../../shared/types";
import { writeAtomic } from "./atomicWrite";
import { checkId } from "./ids";

const RECORD_EVERY_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 90;
const ENDING = ".json.gz";
/** After the time in the name of a version that lost against another device's. */
const CONFLICT = "-conflict";

const digest = (text: string) => createHash("sha256").update(text).digest("base64");
const dayOf = (time: number) => new Date(time).toDateString();

/** Earlier versions of pages, as `<pageId>/<time>.json.gz`, or `<time>-conflict.json.gz`. */
export class History {
  /** The newest version of each page: when it was recorded and what it held. */
  private readonly newest = new Map<string, { time: number; digest: string; isConflict: boolean }>();

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records the page, unless its newest version is the same. */
  async record(page: PageFile, isConflict = false): Promise<void> {
    const pageId = checkId(page.folio.id);
    const text = JSON.stringify(page);
    const newest = await this.newestOf(pageId);
    if (newest?.digest === digest(text) && (!isConflict || newest.isConflict)) return;
    // Never the same name twice, even within a millisecond.
    const time = Math.max(this.now(), (newest?.time ?? 0) + 1);
    await mkdir(join(this.dir, pageId), { recursive: true });
    await writeAtomic(join(this.dir, pageId, `${time}${isConflict ? CONFLICT : ""}${ENDING}`), await promisify(gzip)(text));
    this.newest.set(pageId, { time, digest: digest(text), isConflict });
  }

  /** Records the page if the newest version is 10 minutes old. */
  async recordNowAndThen(page: PageFile): Promise<void> {
    const newest = await this.newestOf(checkId(page.folio.id));
    if (!newest || this.now() - newest.time >= RECORD_EVERY_MS) await this.record(page);
  }

  /** The newest first. */
  async list(pageId: string): Promise<Version[]> {
    const names = await readdir(join(this.dir, checkId(pageId))).catch(() => []);
    return names
      .filter((name) => /^\d+(-conflict)?\.json\.gz$/.test(name))
      .map((name) => ({ id: name.slice(0, -ENDING.length), time: Number.parseInt(name), ...(name.includes(CONFLICT) && { isConflict: true as const }) }))
      .sort((a, b) => b.time - a.time);
  }

  async read(pageId: string, id: string): Promise<PageFile> {
    const packed = await readFile(join(this.dir, checkId(pageId), `${checkId(id)}${ENDING}`));
    return parsePage((await promisify(gunzip)(packed)).toString("utf8"));
  }

  /** Keeps every version of the last day, then the last one of each day for 90 days. */
  async prune(): Promise<void> {
    const now = this.now();
    for (const pageId of await readdir(this.dir).catch(() => [])) {
      const versions = await this.list(pageId);
      const days = new Set<string>();
      for (const [index, { id, time }] of versions.entries()) {
        const day = dayOf(time);
        const lastOfDay = !days.has(day);
        days.add(day);
        // The newest version always stays: a damaged page is recovered from it.
        const keep = index === 0 || now - time <= DAY_MS || (lastOfDay && now - time <= KEEP_DAYS * DAY_MS);
        if (!keep) await rm(join(this.dir, pageId, `${id}${ENDING}`), { force: true });
      }
    }
  }

  private async newestOf(pageId: string) {
    const known = this.newest.get(pageId);
    if (known) return known;
    const [last] = await this.list(pageId);
    if (!last) return undefined;
    const page = await this.read(pageId, last.id).catch(() => null);
    const newest = { time: last.time, digest: page ? digest(JSON.stringify(page)) : "", isConflict: !!last.isConflict };
    this.newest.set(pageId, newest);
    return newest;
  }
}
