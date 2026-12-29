import type { Place } from "./look";

/** Where someone was in each notebook on this device. Losing it does no harm. */
const KEY = "places";
const MOST = 100;
const LATER_MS = 500;

const read = (): Record<string, Place> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};

let waiting: [docId: string, place: Place] | null = null;

const write = () => {
  if (!waiting) return;
  const [docId, place] = waiting;
  waiting = null;
  const { [docId]: _old, ...others } = read();
  // The newest is last, and the oldest go.
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(others).slice(1 - MOST), [docId, place]])));
};
addEventListener("pagehide", write);

export function lastPlace(docId: string): Place | null {
  write();
  return read()[docId] ?? null;
}

/** Scrolling calls this all the time, so it's written a moment later. */
export function rememberPlace(docId: string, place: Place) {
  if (waiting && waiting[0] !== docId) write();
  if (!waiting) setTimeout(write, LATER_MS);
  waiting = [docId, place];
}
