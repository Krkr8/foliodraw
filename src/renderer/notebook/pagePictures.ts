import { createPageImages, type PageImages, type WantedPage } from "../pdf/pageImages";
import type { InkDone, InkJob } from "./inkWorker";

/** Pages with fewer shapes are loaded even while someone scrolls fast. */
const LIGHT = 150;
/** At most this many bytes of pictures. They're only there while someone scrolls. */
const BUDGET = 80e6;
/** After this long without any use, the worker's memory (about 100 MB) is given back. */
const IDLE_MS = 3000;

export interface PagePictures extends Pick<PageImages, "picturesOf" | "close"> {
  want(pages: readonly WantedPage[], unit: number): void;
  /** False until it's known. */
  isLight(pageId: string): boolean;
  /** Lets go of all pictures. */
  forget(): void;
}

/** Pictures of what's written on pages, made in the background, for scrolling past them. */
export function createPagePictures({ read, onReady }: { read(pageId: string): Promise<string>; onReady(): void }): PagePictures {
  let worker: Worker | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let number = 0;
  const waiting = new Map<number, (done: InkDone) => void>();
  const counts = new Map<string, number>();

  const stopWorker = () => {
    worker?.terminate();
    worker = null;
    for (const [number, done] of waiting) done({ number, count: 0 });
    waiting.clear();
  };
  const send = (job: Omit<InkJob, "number">) => {
    if (!worker) {
      worker = new Worker(new URL("./inkWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<InkDone>) => {
        waiting.get(data.number)?.(data);
        waiting.delete(data.number);
      };
      worker.onerror = stopWorker;
    }
    clearTimeout(idle);
    idle = setTimeout(stopWorker, IDLE_MS);
    return new Promise<InkDone>((done) => {
      waiting.set(++number, done);
      worker!.postMessage({ ...job, number } satisfies InkJob);
    });
  };

  const images = createPageImages({
    async draw(id, region, signal) {
      const text = await read(id);
      signal.throwIfAborted();
      const { image, count } = await send({ text, region });
      if (!image) throw new Error("No picture");
      if (signal.aborted) image.close();
      signal.throwIfAborted();
      counts.set(id, count);
      return image;
    },
    onReady,
    budget: BUDGET,
    mostPixels: 4e6,
  });

  return {
    picturesOf: images.picturesOf,
    want: images.want,
    forget() {
      images.forget();
      images.retry(); // next time, pages that couldn't be drawn get another chance
    },
    isLight: (id) => (counts.get(id) ?? Infinity) < LIGHT,
    close() {
      clearTimeout(idle);
      images.close();
      stopWorker();
    },
  };
}
