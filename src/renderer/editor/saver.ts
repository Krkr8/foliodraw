import type { PageFile } from "../../shared/types";

export type SaveState = "saved" | "saving" | "failed";

export interface Saver {
  changed(page: PageFile): void;
  /** Saves now. Rejects if that doesn't work. */
  flush(): Promise<void>;
  /** True if everything is saved. */
  readonly idle: boolean;
  /** Never saves again. */
  stop(): void;
}

const RETRY_MS = 5000;
/** Someone who keeps writing still gets saved this often. */
const LONGEST_WAIT_MS = 5000;

/** Saves a page a moment after its last change, one write at a time. */
export function createSaver({
  write,
  delayMs = 1000,
  onState,
}: {
  write(page: PageFile): Promise<void>;
  delayMs?: number;
  onState(state: SaveState): void;
}): Saver {
  let next: PageFile | null = null;
  let waitingSince = 0;
  let running: Promise<void> | null = null;
  let failed = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void run().catch(() => {}), delay);
  };

  const attempt = async (page: PageFile) => {
    onState("saving");
    try {
      await write(page);
      failed = false;
      running = null;
      if (!next) onState("saved");
    } catch (error) {
      failed = true;
      if (!stopped) next ??= page; // unless something newer is already waiting
      onState("failed");
      throw error;
    } finally {
      running = null;
      if (next) {
        waitingSince = Date.now();
        schedule(failed ? RETRY_MS : delayMs);
      }
    }
  };

  const run = async (): Promise<void> => {
    while (running) await running.catch(() => {});
    if (!next) return;
    clearTimeout(timer);
    const page = next;
    next = null;
    running = attempt(page);
    await running;
  };

  return {
    get idle() {
      return !next && !running;
    },
    stop() {
      stopped = true;
      next = null;
      clearTimeout(timer);
    },
    changed(page) {
      if (stopped) return;
      if (!next) waitingSince = Date.now();
      next = page;
      if (!running && !failed) schedule(Math.min(delayMs, Math.max(0, waitingSince + LONGEST_WAIT_MS - Date.now())));
    },
    flush: run,
  };
}
