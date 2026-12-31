import type { Stamped } from "../../shared/types";
import { checkName, DOCUMENT_ENDING, nameKey, usableName } from "../vault/names";
import type { Place } from "./copies";

const parts = (path: string) => (path ? path.split("/") : []);
export const pathFor = ({ folder, name }: Place) => [...parts(folder), name + DOCUMENT_ENDING].join("/");
export const parentOf = (path: string) => parts(path).slice(0, -1).join("/");

/** A document's place, with names that work on every system. */
export function placeOf(path: string): Place {
  const usable = (name: string) => {
    try {
      return checkName(name);
    } catch {
      return usableName(name, "Folder");
    }
  };
  const name = parts(path).at(-1)!.slice(0, -DOCUMENT_ENDING.length);
  return { folder: parts(parentOf(path)).map(usable).join("/"), name: usable(name) };
}

export const isSamePlace = (a: Place, b: Place) => a.folder === b.folder && a.name === b.name;

interface Placed {
  id: string;
  createdAt: number;
  place: Stamped<Place>;
}

/**
 * Gives documents that want the same place a number, except the oldest. Names
 * that Windows can't tell apart count as the same. Every device comes to the
 * same places by itself, so they are nobody's change.
 */
export function separate(documents: readonly Placed[]): Map<string, Stamped<Place>> {
  const keyOf = (place: Place) => nameKey(pathFor(place));
  const taken = new Set(documents.map(({ place }) => keyOf(place.v)));
  const first = new Set<string>();
  const moved = new Map<string, Stamped<Place>>();
  for (const { id, place } of documents.toSorted((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (!first.has(keyOf(place.v))) {
      first.add(keyOf(place.v));
      continue;
    }
    const { folder, name } = place.v;
    const short = usableName(name, "Document"); // there has to be room for the number
    let v: Place;
    let number = 2;
    do v = { folder, name: `${short} ${number++}` };
    while (taken.has(keyOf(v)));
    taken.add(keyOf(v));
    first.add(keyOf(v));
    moved.set(id, { v, n: place.n + 1, d: "" });
  }
  return moved;
}
