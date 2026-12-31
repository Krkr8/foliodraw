import type { PageSize } from "../../shared/types";

/** A part of a page in pixels, when one unit of the page is `scale` pixels. */
export interface Region {
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Picture extends Region {
  image: ImageBitmap;
}

export interface WantedPage extends PageSize {
  id: string;
  /** What the window shows of it, in units from its corner; null for pages near the view. */
  part: { x: number; y: number; width: number; height: number } | null;
}

export interface PageImages {
  /** What there is of a page: all of it, and perhaps a sharper part to put over that. */
  picturesOf(id: string): Picture[];
  /** Pages that couldn't be drawn. */
  failed: ReadonlySet<string>;
  /** What should be there, the most important first. `unit` is how many pixels one unit has on the screen. */
  want(pages: readonly WantedPage[], unit: number): void;
  /** Something that kept it from drawing is over. */
  wake(): void;
  /** Lets go of every picture. */
  forget(): void;
  /** Tries pages that failed again. */
  retry(): void;
  close(): void;
}

interface Options {
  draw(id: string, region: Region, signal: AbortSignal): Promise<ImageBitmap>;
  onReady(): void;
  onFailed?(id: string, error: unknown): void;
  /** False while someone writes: the pen comes first. */
  mayDraw?(): boolean;
  /** Bytes for all pictures together. */
  budget?: number;
  /** Bytes for pages nobody is near to any more: they are quickly drawn again. */
  spare?: number;
  /** Larger pages are drawn whole only this large, with a sharp part where the window is. */
  mostPixels?: number;
}

/** While someone zooms, every picture would be outdated before it's ready. */
const SETTLE_MS = 120;
/** How far beyond the window a sharp part goes, as a share of the window. */
const BEYOND = 0.35;

const bytes = ({ width, height }: Region) => width * height * 4;
const same = (a: number, b: number) => Math.abs(a / b - 1) < 1e-4;

export function createPageImages({ draw, onReady, onFailed, mayDraw = () => true, budget = 200e6, spare = 40e6, mostPixels = 8e6 }: Options): PageImages {
  /** By page id, the one wanted longest ago first. */
  const kept = new Map<string, { whole?: Picture; part?: Picture }>();
  const failed = new Set<string>();
  let wanted: readonly WantedPage[] = [];
  let unit = 1;
  let settled = 0;
  let work: { id: string; region: Region; kind: "whole" | "part"; stop: AbortController } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isClosed = false;

  const scaleOf = ({ width, height }: PageSize) => Math.min(unit, Math.sqrt(mostPixels / (width * height)));
  const wholeOf = (page: WantedPage): Region => {
    const scale = scaleOf(page);
    return { scale, x: 0, y: 0, width: Math.max(1, Math.round(page.width * scale)), height: Math.max(1, Math.round(page.height * scale)) };
  };
  /** The sharp part a page needs, or null if all of it is sharp. */
  const partOf = (page: WantedPage): Region | null => {
    if (!page.part || same(scaleOf(page), unit)) return null;
    const { part } = page;
    const [besideX, besideY] = [part.width * BEYOND, part.height * BEYOND];
    const x = Math.max(0, Math.floor((part.x - besideX) * unit));
    const y = Math.max(0, Math.floor((part.y - besideY) * unit));
    const right = Math.min(Math.round(page.width * unit), Math.ceil((part.x + part.width + besideX) * unit));
    const bottom = Math.min(Math.round(page.height * unit), Math.ceil((part.y + part.height + besideY) * unit));
    return right > x && bottom > y ? { scale: unit, x, y, width: right - x, height: bottom - y } : null;
  };
  const covers = (region: Region, { part, width, height }: WantedPage) =>
    !!part &&
    same(region.scale, unit) &&
    region.x <= Math.max(0, part.x) * unit + 1 &&
    region.y <= Math.max(0, part.y) * unit + 1 &&
    region.x + region.width >= Math.min(width, part.x + part.width) * unit - 1 &&
    region.y + region.height >= Math.min(height, part.y + part.height) * unit - 1;

  const total = (of: Iterable<string> = kept.keys()) => {
    let sum = 0;
    for (const id of of) for (const picture of Object.values(kept.get(id) ?? {})) sum += bytes(picture);
    return sum;
  };
  const drop = (id: string, kind: "whole" | "part") => {
    const pictures = kept.get(id);
    pictures?.[kind]?.image.close();
    delete pictures?.[kind];
    if (pictures && !pictures.whole && !pictures.part) kept.delete(id);
  };
  const dropAll = () => {
    for (const id of [...kept.keys()]) {
      drop(id, "part");
      drop(id, "whole");
    }
  };
  /** Makes room. What's in view always stays. */
  const tidy = () => {
    const inView = new Set(wanted.flatMap(({ id, part }) => (part ? [id] : [])));
    const near = new Set(wanted.map(({ id }) => id));
    const others = [...kept.keys()].filter((id) => !inView.has(id));
    for (const id of others) if (kept.get(id)!.part) drop(id, "part");
    const away = others.filter((id) => !near.has(id));
    for (const id of away) {
      if (total() <= budget && total(away.filter((id) => kept.has(id))) <= spare) break;
      drop(id, "whole");
    }
    for (const id of others) {
      if (total() <= budget) return;
      drop(id, "whole");
    }
  };

  const next = (): { page: WantedPage; region: Region; kind: "whole" | "part" } | null => {
    const calm = performance.now() >= settled;
    const inView = wanted.filter(({ id, part }) => part && !failed.has(id));
    for (const page of inView) if (!kept.get(page.id)?.whole) return { page, region: wholeOf(page), kind: "whole" };
    if (!calm) return null;
    for (const page of inView) {
      const region = partOf(page);
      const part = kept.get(page.id)?.part;
      if (region && !(part && covers(part, page))) return { page, region, kind: "part" };
    }
    for (const page of wanted) {
      if (failed.has(page.id)) continue;
      const { whole } = kept.get(page.id) ?? {};
      const region = wholeOf(page);
      if (whole && same(whole.scale, region.scale)) continue;
      // Pictures of other pages don't count: they make room for this one.
      if (!page.part && total(wanted.map(({ id }) => id)) - (whole ? bytes(whole) : 0) + bytes(region) > budget) continue;
      return { page, region, kind: "whole" };
    }
    return null;
  };

  const go = () => {
    clearTimeout(timer);
    if (isClosed || work || !mayDraw()) return;
    const job = next();
    if (!job) {
      const wait = settled - performance.now();
      if (wait > 0) timer = setTimeout(go, Math.ceil(wait));
      return;
    }
    const { id } = job.page;
    const mine = (work = { id, region: job.region, kind: job.kind, stop: new AbortController() });
    draw(id, job.region, mine.stop.signal).then(
      (image) => {
        if (mine.stop.signal.aborted) return image.close();
        drop(id, job.kind);
        const pictures = kept.get(id) ?? {};
        pictures[job.kind] = { ...job.region, image };
        // The last one is the newest.
        kept.delete(id);
        kept.set(id, pictures);
        failed.delete(id);
        finish();
      },
      (error) => {
        if (mine.stop.signal.aborted) return;
        failed.add(id);
        onFailed?.(id, error);
        finish();
      },
    );
    const finish = () => {
      work = null;
      dropOldParts();
      tidy();
      onReady();
      go();
    };
  };
  /** Once a whole page is sharp again, the part over it isn't needed. */
  const dropOldParts = () => {
    for (const page of wanted) {
      const { whole, part } = kept.get(page.id) ?? {};
      if (part && whole && same(whole.scale, unit)) drop(page.id, "part");
    }
  };

  /** True if what's being drawn is of no use any more. */
  const isOutdated = ({ id, region, kind }: NonNullable<typeof work>) => {
    const page = wanted.find((page) => page.id === id);
    if (!page) return true;
    if (kind === "whole") return !!kept.get(id)?.whole && !same(region.scale, scaleOf(page));
    // While someone moves on, the last place's picture is still better than a blurred one.
    return !page.part || !same(region.scale, unit);
  };

  return {
    failed,
    picturesOf(id) {
      const { whole, part } = kept.get(id) ?? {};
      return [whole, part].filter((picture) => picture !== undefined);
    },
    want(pages, newUnit) {
      if (!same(unit, newUnit)) settled = performance.now() + SETTLE_MS;
      unit = newUnit;
      wanted = pages;
      for (const { id } of pages.toReversed()) {
        const pictures = kept.get(id);
        if (!pictures) continue;
        kept.delete(id);
        kept.set(id, pictures);
      }
      dropOldParts();
      if (work && isOutdated(work)) {
        work.stop.abort();
        work = null;
      }
      go();
    },
    wake: go,
    forget() {
      work?.stop.abort();
      work = null;
      dropAll();
    },
    retry() {
      if (!failed.size) return;
      failed.clear();
      go();
    },
    close() {
      isClosed = true;
      clearTimeout(timer);
      work?.stop.abort();
      work = null;
      dropAll();
    },
  };
}
