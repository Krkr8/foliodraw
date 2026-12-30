const running = new Set<Promise<unknown>>();

/** Marks work that has to end before the app does, for example an import. */
export function finishFirst<T>(work: Promise<T>): Promise<T> {
  running.add(work);
  const done = () => void running.delete(work);
  work.then(done, done);
  return work;
}

/** Waits for all of it, also for what it starts in the meantime. Its problems are told elsewhere. */
export async function allFinished(): Promise<void> {
  while (running.size) await Promise.allSettled(running);
}
