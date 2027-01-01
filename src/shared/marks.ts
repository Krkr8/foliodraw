import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { PageFile } from "./types";

/*
 * Each page notes who changed what about its shapes, so that two devices'
 * changes to one page can be put together without a server and without clocks.
 * Shapes that never changed after they were first saved need no note.
 */

/**
 * When something changed: the shape's version then, and the device. Without a
 * note it's the shape's own version and nonce. The higher version is newer,
 * then the lower second number. That one is the same for everything a device
 * does, so a selection both devices recolored doesn't end up in two colors.
 */
export type Stamp = readonly [version: number, by: number];
/** How often each device changed something. */
export type Counts = Record<string, number>;

/** The note about a shape. The names are short because there can be thousands. */
export interface ShapeMarks {
  /** When everything last changed that isn't in `c`. */
  b: Stamp;
  /** Groups of properties that changed at another time. */
  c?: Record<string, Stamp>;
  /** The shape's version, if it isn't the highest one here. */
  v?: number;
  x?: Counts;
  /** It was deleted by someone who had seen these changes; 1 means all of them. */
  g?: 1 | { b: number; x?: Counts };
}

export interface PageMarks {
  background?: Stamp;
  shapes?: Record<string, ShapeMarks>;
}

/** A note, spelled out. */
export interface State {
  version: number;
  base: Stamp;
  groups: Map<string, Stamp>;
  counts: Counts;
  /** The changes a deletion had seen; null if nobody deleted it. */
  seen: Counts | null;
}

export type Shape = Record<string, unknown> & Pick<ExcalidrawElement, "id" | "type" | "version" | "versionNonce" | "isDeleted" | "index" | "updated">;
export const shapesOf = (page: PageFile) => page.elements as unknown as readonly Shape[];

/** Counts changes nobody noted, by the shape's version. No device has this name. */
const UNKNOWN = "";
/** These say something about the change itself, or follow from other shapes. */
const NOT_GROUPS = new Set(["id", "type", "version", "versionNonce", "updated", "isDeleted", "boundElements"]);
/** Excalidraw works these out together, so they can't come from two sides. */
const PLACE = new Set(
  "x y width height angle points pressures simulatePressure lastCommittedPoint crop scale startBinding endBinding elbowed fixedSegments startIsSpecial endIsSpecial".split(" "),
);
const TEXT = new Set("text originalText fontSize fontFamily lineHeight autoResize width height".split(" "));

/** What's left of a shape that was deleted long ago, besides its id and version. */
const LASTING = new Set(["index", "customData"]);

/** True for a shape that was deleted long ago. It can't be drawn any more. */
export const isSlim = (shape: Pick<Shape, "isDeleted">) => shape.isDeleted && (shape as Shape).x === undefined;

/** What has to stay of a deleted shape. Its notes in `state` get shorter too. */
export function slim(shape: Shape, state: State): Shape {
  const { id, type, version, versionNonce, isDeleted, index, updated } = shape;
  const { cut, cutBy } = (shape.customData ?? {}) as { cut?: unknown; cutBy?: unknown };
  const isCut = cut !== undefined || cutBy !== undefined;
  for (const group of state.groups.keys()) if (!LASTING.has(group) || (group === "customData" && !isCut)) state.groups.delete(group);
  return {
    id,
    type,
    version,
    versionNonce,
    isDeleted,
    index,
    updated,
    ...(isCut && { customData: shape.customData }),
    // Without these, FolioDraw 0.3 takes the page for a damaged one.
    ...(["freedraw", "line", "arrow"].includes(type) && { points: [] }),
    ...(type === "text" && { text: "" }),
  };
}

/** Which properties are one: `place`, `text`, or a property by itself. */
const groupOf = (type: string, name: string) => (type === "text" && TEXT.has(name) ? "text" : PLACE.has(name) ? "place" : name);

/** A shape's properties by group. */
export function groupsOf(shape: Shape): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  const isSmall = isSlim(shape);
  for (const name of Object.keys(shape)) {
    if (NOT_GROUPS.has(name) || (isSmall && !LASTING.has(name)) || shape[name] === undefined) continue;
    const group = groupOf(shape.type, name);
    const names = groups.get(group);
    if (names) names.push(name);
    else groups.set(group, [name]);
  }
  return groups;
}

export const isNewer = (a: Stamp, b: Stamp) => (a[0] !== b[0] ? a[0] > b[0] : a[1] < b[1]);
export const isSameStamp = (a: Stamp, b: Stamp) => a[0] === b[0] && a[1] === b[1];
export const laterStamp = (a: Stamp, b: Stamp) => (isNewer(a, b) ? a : b);
export const stampOf = ({ groups, base }: State, group: string) => groups.get(group) ?? base;

export function joinCounts(a: Counts = {}, b: Counts = {}): Counts {
  const all = new Map(Object.entries(a));
  for (const [device, count] of Object.entries(b)) all.set(device, Math.max(count, all.get(device) ?? 0));
  return Object.fromEntries([...all].sort(([p], [q]) => (p < q ? -1 : 1)));
}
/** True if someone who had seen `seen` knew of all these changes. */
export const covers = (seen: Counts, counts: Counts) => Object.entries(counts).every(([device, count]) => count <= (seen[device] ?? 0));
const plus = (counts: Counts, device: number): Counts => joinCounts(counts, { [device]: (counts[device] ?? 0) + 1 });
const isSame = (a: unknown, b: unknown) => Object.is(a, b) || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

const highest = ({ b, c }: ShapeMarks) => Object.values(c ?? {}).reduce((most, [version]) => Math.max(most, version), b[0]);

export function readMarks(shape: Shape, marks?: ShapeMarks): State {
  const { version, versionNonce, isDeleted } = shape;
  const known = marks && Object.fromEntries(Object.entries(marks.x ?? {}));
  if (marks && version === (marks.v ?? highest(marks))) {
    const counts = joinCounts({ [UNKNOWN]: marks.b[0] }, known);
    const seen = marks.g === 1 ? counts : marks.g ? joinCounts({ [UNKNOWN]: marks.g.b }, marks.g.x) : null;
    return { version, base: marks.b, groups: new Map(Object.entries(marks.c ?? {})), counts, seen };
  }
  // There's no note, or a program that doesn't know them changed the shape after it.
  const counts = joinCounts({ [UNKNOWN]: version }, known);
  return { version, base: [version, versionNonce], groups: new Map(), counts, seen: isDeleted ? counts : null };
}

/** The shortest note that says the same; undefined if the shape says it all itself. */
export function writeMarks({ version, base, groups, counts, seen }: State, { versionNonce, isDeleted }: Shape): ShapeMarks | undefined {
  const listed = [...groups].filter(([, stamp]) => !isSameStamp(stamp, base)).sort(([p], [q]) => (p < q ? -1 : 1));
  const { [UNKNOWN]: _base, ...x } = counts;
  const hasCounts = Object.keys(x).length > 0;
  const sawAll = !!seen && covers(seen, counts) && covers(counts, seen);
  if (!listed.length && !hasCounts && isSameStamp(base, [version, versionNonce]) && (isDeleted ? sawAll : !seen)) return;
  const marks: ShapeMarks = { b: base, ...(listed.length && { c: Object.fromEntries(listed) }) };
  if (version !== highest(marks)) marks.v = version;
  if (hasCounts) marks.x = x;
  if (seen) {
    const { [UNKNOWN]: b = 0, ...x } = seen;
    marks.g = sawAll ? 1 : { b, ...(Object.keys(x).length && { x }) };
  }
  return marks;
}

/**
 * Counts what was changed on a page since `base` once more, for this device.
 * For changes made under another device's name: that one may have counted as far
 * with other changes, and then these would look like something everyone knows.
 */
export function recount(page: PageFile, base: Pick<PageFile, "elements"> | null, device: number): PageFile {
  const before = new Map((base?.elements ?? []).map((shape) => [shape.id, shape]));
  const shapes = new Map(Object.entries(page.marks?.shapes ?? {}));
  for (const shape of shapesOf(page)) {
    const was = before.get(shape.id);
    if (shape.isDeleted || (was && was.version === shape.version && was.versionNonce === shape.versionNonce)) continue;
    const state = readMarks(shape, shapes.get(shape.id));
    shapes.set(shape.id, writeMarks({ ...state, counts: plus(state.counts, device) }, shape)!);
  }
  return withMarks({ ...page, folio: { ...page.folio, edits: plus(page.folio.edits ?? {}, device) } }, shapes, page.marks?.background);
}

/** Always in the same order, so the same notes make the same file. */
export const withMarks = (page: PageFile, shapes: ReadonlyMap<string, ShapeMarks>, background: Stamp | undefined): PageFile => {
  const { marks: _marks, ...rest } = page;
  if (!shapes.size && !background) return rest;
  return { ...rest, marks: { ...(background && { background }), ...(shapes.size && { shapes: Object.fromEntries([...shapes].sort(([p], [q]) => (p < q ? -1 : 1))) }) } };
};

/**
 * Notes what this device changed: `now` with new marks, or as it is if nothing
 * changed. `before` is the same page with the marks it had. `asShown` does
 * to its shapes what the canvas did when it read them, so that doesn't count.
 */
export function updateMarks(before: PageFile, now: PageFile, device: number, asShown: (shape: ExcalidrawElement) => ExcalidrawElement = (shape) => shape): PageFile {
  const old = new Map(shapesOf(before).map((shape) => [shape.id, shape]));
  const shapes = new Map(Object.entries(before.marks?.shapes ?? {}));
  const current = new Map(shapesOf(now).map((shape) => [shape.id, shape]));
  /** Notes that changed, and the shapes someone really did something to. */
  const states = new Map<string, State>();
  const touched = new Set<string>();

  for (const shape of current.values()) {
    const was = old.get(shape.id);
    if (!was) {
      shapes.delete(shape.id);
      touched.add(shape.id);
      continue;
    }
    if (was === shape || (was.version === shape.version && was.versionNonce === shape.versionNonce && was.index === shape.index && was.isDeleted === shape.isDeleted)) continue;
    const shown = asShown(was as unknown as ExcalidrawElement) as unknown as Shape;
    const state = readMarks(was, shapes.get(shape.id));
    state.version = shape.version;
    let isTouched = false;
    for (const group of new Set([...groupsOf(shown).keys(), ...groupsOf(shape).keys()])) {
      const names = new Set([...(groupsOf(shown).get(group) ?? []), ...(groupsOf(shape).get(group) ?? [])]);
      if ([...names].every((name) => isSame(shown[name], shape[name]))) continue;
      state.groups.set(group, [Math.max(shape.version, stampOf(state, group)[0] + 1), device]);
      // Shapes get another place in the order when others come between them.
      if (group !== "index") isTouched = true;
    }
    if (shape.isDeleted) {
      if (!was.isDeleted) {
        state.seen = joinCounts(state.counts, state.seen ?? {});
        touched.add(shape.id);
      }
    } else if (isTouched || was.isDeleted) {
      state.counts = plus(state.counts, device);
      touched.add(shape.id);
    }
    states.set(shape.id, state);
  }

  // A label and its box belong together: if one of them comes back, so does the other.
  for (const id of [...touched]) {
    const shape = current.get(id)!;
    if (shape.isDeleted) continue;
    const labels = ((shape.boundElements as { id: string; type: string }[] | null) ?? []).filter(({ type }) => type === "text").map(({ id }) => id);
    for (const other of [...labels, ...(typeof shape.containerId === "string" ? [shape.containerId] : [])]) {
      const partner = current.get(other);
      if (!partner || partner.isDeleted || touched.has(other)) continue;
      const state = states.get(other) ?? readMarks(partner, shapes.get(other));
      states.set(other, { ...state, counts: plus(state.counts, device) });
    }
  }

  for (const [id, state] of states) {
    const marks = writeMarks(state, current.get(id)!);
    if (marks) shapes.set(id, marks);
    else shapes.delete(id);
  }
  for (const id of shapes.keys()) if (!current.has(id)) shapes.delete(id);
  const newBackground = now.appState.viewBackgroundColor !== before.appState.viewBackgroundColor;
  const background: Stamp | undefined = newBackground ? [(before.marks?.background?.[0] ?? 0) + 1, device] : before.marks?.background;
  const isEdited = newBackground || touched.size > 0;
  if (!isEdited && !states.size) return now.marks === before.marks ? now : withMarks(now, shapes, background);
  return withMarks(isEdited ? { ...now, folio: { ...now.folio, edits: plus(now.folio.edits ?? {}, device) } } : now, shapes, background);
}
