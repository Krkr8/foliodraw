import { useSyncExternalStore } from "react";
import type { SyncStatus, SyncView } from "../../shared/sync";

let view: SyncView = { way: null, canUseDrive: false, status: { state: "off", waiting: 0, damaged: 0 } };
const listeners = new Set<() => void>();
const set = (next: SyncView) => {
  view = next;
  for (const listener of listeners) listener();
};
window.folio.sync.onChange(set);
void window.folio.sync.get().then(set);
window.addEventListener("online", () => void window.folio.sync.now());

export const useSync = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => view,
  );

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);

export function describe({ state, problem, waiting, damaged }: SyncStatus): string {
  if (state === "problem") return problem ?? "Syncing didn't work.";
  if (state === "off") return "Off";
  if (state === "syncing") return "Syncing…";
  if (damaged) return `Up to date, except for ${files(damaged)} from another computer that can't be read.`;
  return waiting ? `Waiting for ${files(waiting)} from your other computers.` : "Up to date";
}
