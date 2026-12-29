import { useSyncExternalStore } from "react";
import { DEFAULT_SETTINGS, type Settings } from "../../shared/settings";

let settings = DEFAULT_SETTINGS;
const listeners = new Set<() => void>();

const update = (next: Settings) => {
  settings = next;
  for (const listener of listeners) listener();
};

export const loadSettings = async () => update(await window.folio.settings.get());

export const currentSettings = () => settings;

export async function changeSettings(changes: Partial<Settings>) {
  update({ ...settings, ...changes }); // right away; saving follows
  update(await window.folio.settings.set(changes));
}

export const useSettings = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, currentSettings);
