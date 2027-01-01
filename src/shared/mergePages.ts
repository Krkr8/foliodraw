import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { covers, groupsOf, isNewer, isSameStamp, isSlim, joinCounts, laterStamp, readMarks, shapesOf, slim, stampOf, withMarks, writeMarks, type Shape, type ShapeMarks, type Stamp, type State } from "./marks";
import { inOrder } from "./orderKeys";
import { mergeHeads } from "./stamped";
import type { PageFile } from "./types";

export interface MergedPage {
  /** The same object as `a` if there's nothing new in `b`. */
  page: PageFile;
  /** What the page would show where both sides changed the same thing, if the other side had won. */
  lost: ExcalidrawElement[];
  /** Something `a` changed since `base` was replaced by someone who knew of it, or perhaps by a device that merged the two before. */
  isReplaced: boolean;
}

/** A shape on its way into the merged page. */
interface Item {
  shape: Shape;
  state: State;
  a?: Shape;
  b?: Shape;
  /** With what the other side had wanted. */
  lost?: Shape;
  isReplaced?: boolean;
}

interface Bound {
  id: string;
  type: "arrow" | "text";
}
/** What the partial eraser notes: on a piece which cut made it, on the stroke which cut took it away. */
interface CutNotes {
  cut?: { id: string; of: string; as: string };
  cutBy?: string;
}

/** Merging has to work without anyone's help, so changes it makes itself count as nobody's. That wins against a device's. */
const NOBODY = 0;

/** The same text for the same value on every device. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner) => (inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([p], [q]) => (p < q ? -1 : 1))) : inner)) ?? "";
const isSame = (a: unknown, b: unknown) => Object.is(a, b) || (typeof a === "object" && typeof b === "object" && canonical(a) === canonical(b));

/** A number made from a text, for a nonce that's the same on every device (FNV-1a). */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  return (value >>> 1) | 1;
}

const isAlive = ({ seen, counts }: State) => !seen || !covers(seen, counts);

/** Puts one shape together from the newest of each group of properties. */
function mergeShape(a: Shape, b: Shape, inA: State, inB: State, base: State | null): Item {
  const [groupsA, groupsB] = [groupsOf(a), groupsOf(b)];
  const shape: Shape = { ...a };
  const lost: Shape = { ...a };
  let isLost = false;
  let isReplaced = false;
  const take = (into: Shape, from: Shape, group: string) => {
    for (const name of [...(groupsA.get(group) ?? []), ...(groupsB.get(group) ?? [])]) {
      if (from[name] === undefined) delete into[name];
      else into[name] = from[name];
    }
  };
  /** Its other properties wouldn't fit another kind of shape. */
  const isSmall = isSlim(a) !== isSlim(b);
  const whole = a.type === b.type ? null : isSmall ? (isSlim(a) ? b : a) : isNewer([a.version, a.versionNonce], [b.version, b.versionNonce]) ? a : b;
  const state: State = {
    version: Math.max(inA.version, inB.version),
    base: laterStamp(inA.base, inB.base),
    groups: new Map(),
    counts: joinCounts(inA.counts, inB.counts),
    seen: inA.seen || inB.seen ? joinCounts(inA.seen ?? {}, inB.seen ?? {}) : null,
  };
  // Someone who had seen the other's changes meant to replace them.
  const isApart = !covers(inA.counts, inB.counts) && !covers(inB.counts, inA.counts);
  for (const group of new Set([...groupsA.keys(), ...groupsB.keys(), ...inA.groups.keys(), ...inB.groups.keys()])) {
    const [stampA, stampB] = [stampOf(inA, group), stampOf(inB, group)];
    const values = (from: Shape, groups: Map<string, string[]>) => canonical((groups.get(group) ?? []).toSorted().map((name) => [name, from[name]]));
    const knows = (state: State, groups: Map<string, string[]>) => groups.has(group) || state.groups.has(group);
    let fromB: boolean;
    let stamp: Stamp;
    if (whole) [fromB, stamp] = [whole === b, whole === b ? stampB : stampA];
    else if (!knows(inA, groupsA)) [fromB, stamp] = [true, stampB];
    else if (!knows(inB, groupsB)) [fromB, stamp] = [false, stampA];
    else if (isSameStamp(stampA, stampB)) [fromB, stamp] = [values(b, groupsB) < values(a, groupsA), stampA];
    else [fromB, stamp] = isNewer(stampB, stampA) ? [true, stampB] : [false, stampA];
    state.groups.set(group, stamp);
    if (fromB) take(shape, b, group);
    const isDisputed = base && isApart && group !== "index" && ![stampA, stampB].some((stamp) => isSameStamp(stamp, stampOf(base, group))) && !isSameStamp(stampA, stampB);
    if (base && !isApart && group !== "index" && fromB && !isSameStamp(stampA, stampOf(base, group)) && values(a, groupsA) !== values(b, groupsB)) isReplaced = true;
    if (isDisputed && values(a, groupsA) !== values(b, groupsB)) isLost = true;
    take(lost, fromB === !!isDisputed ? a : b, group);
  }
  if (whole) Object.assign(shape, { type: whole.type });
  if (isSmall) {
    // The other one is only needed if it's still there, or was deleted later.
    const [small, full] = isSlim(a) ? [a, b] : [b, a];
    return { shape: !isAlive(state) && small.version >= full.version ? slim(shape, state) : shape, state, a, b };
  }
  return { shape, state, a, b, isReplaced, ...(isLost && { lost }) };
}

/** Finds the pieces of strokes that were cut in another way too, or whose stroke is still there. */
function hiddenPieces(items: ReadonlyMap<string, Item>): Set<string> {
  const hidden = new Map<string, boolean>();
  const isHidden = (id: string): boolean => {
    const known = hidden.get(id);
    if (known !== undefined) return known;
    hidden.set(id, false); // in case someone made a circle
    const { cut } = (items.get(id)!.shape.customData ?? {}) as CutNotes;
    // A copy of a piece has another id. It's a stroke like any other.
    const stroke = cut?.as === id ? items.get(cut.of) : undefined;
    const isOther = !!stroke && (isAlive(stroke.state) || (stroke.shape.customData as CutNotes | undefined)?.cutBy !== cut!.id || isHidden(cut!.of));
    hidden.set(id, isOther);
    return isOther;
  };
  return new Set([...items.keys()].filter(isHidden));
}

/** Which arrows and labels each shape has, as those say it. */
function boundTo(items: Iterable<Item>): Map<string, Bound[]> {
  const bound = new Map<string, Map<string, Bound>>();
  for (const { shape } of items) {
    if (shape.isDeleted) continue;
    const { id, type, containerId } = shape;
    const ends = [shape.startBinding, shape.endBinding].map((end) => (end as { elementId?: unknown } | null | undefined)?.elementId);
    for (const other of type === "text" ? [containerId] : ends) {
      if (typeof other !== "string") continue;
      if (!bound.has(other)) bound.set(other, new Map());
      bound.get(other)!.set(id, { id, type: type === "text" ? "text" : "arrow" });
    }
  }
  return new Map([...bound].map(([id, list]) => [id, [...list.values()].sort((p, q) => (p.id < q.id ? -1 : 1))]));
}

/**
 * Puts two devices' versions of one page together. The result is the same in
 * whatever order devices do this, so they all end up with the same page.
 * `base` is a page both sides knew, best the last one: with it, `lost` holds what
 * both changed since then, and not only strokes that both cut.
 */
export function mergePages(a: PageFile, b: PageFile, base?: PageFile | null): MergedPage {
  const items = new Map<string, Item>();
  const marksOf = (page: PageFile) => new Map(Object.entries(page.marks?.shapes ?? {}));
  const [marksA, marksB, marksBase] = [marksOf(a), marksOf(b), base ? marksOf(base) : null];
  const before = new Map(base ? shapesOf(base).map((shape) => [shape.id, shape]) : []);
  const other = new Map((inOrder(b.elements) as unknown as Shape[]).map((shape) => [shape.id, shape]));
  for (const shape of inOrder(a.elements) as unknown as Shape[]) {
    const theirs = other.get(shape.id);
    other.delete(shape.id);
    const [mark, theirMark] = [marksA.get(shape.id), marksB.get(shape.id)];
    const state = readMarks(shape, mark);
    if (!theirs || (theirs.version === shape.version && theirs.versionNonce === shape.versionNonce && theirs.index === shape.index && isSlim(theirs) === isSlim(shape) && isSame(mark, theirMark))) {
      items.set(shape.id, { shape, state, a: shape, b: theirs });
      continue;
    }
    const was = before.get(shape.id);
    items.set(shape.id, mergeShape(shape, theirs, state, readMarks(theirs, theirMark), was && marksBase ? readMarks(was, marksBase.get(shape.id)) : null));
  }
  for (const shape of other.values()) items.set(shape.id, { shape, state: readMarks(shape, marksB.get(shape.id)), b: shape });

  const change = (item: Item, changes: Partial<Shape>) => {
    if (Object.entries(changes).some(([name, value]) => !isSame(item.shape[name], value))) item.shape = { ...item.shape, ...changes } as Shape;
  };
  const hidden = hiddenPieces(items);
  for (const [id, item] of items) {
    const isDeleted = hidden.has(id) || !isAlive(item.state);
    if (hidden.has(id) && isAlive(item.state) && [item.a, item.b].some((side) => side && !side.isDeleted)) {
      const { cut } = item.shape.customData as { cut: NonNullable<CutNotes["cut"]> };
      item.lost = { ...item.shape, isDeleted: false };
      // To bring these pieces back, the other ones have to go.
      for (const [other, { shape, state }] of items) {
        const { cut: otherCut } = (shape.customData ?? {}) as CutNotes;
        if (otherCut?.of === cut.of && otherCut.id !== cut.id && otherCut.as === other && isAlive(state) && !hidden.has(other)) items.get(other)!.lost = { ...shape, isDeleted: true };
      }
    }
    change(item, { isDeleted });
  }
  const bound = boundTo(items.values());
  for (const [id, item] of items) {
    if (isSlim(item.shape)) continue;
    const isEmpty = (side?: Shape) => !!side && !side.boundElements;
    change(item, { boundElements: bound.get(id) ?? (isEmpty(item.a) || isEmpty(item.b) ? null : []) });
  }
  const sorted = [...items.values()].sort(({ shape: p }, { shape: q }) => ((p.index ?? "") !== (q.index ?? "") ? ((p.index ?? "") < (q.index ?? "") ? -1 : 1) : p.id < q.id ? -1 : 1));
  // Both sides may have added shapes at the same place.
  const ordered = inOrder(sorted.map(({ shape }) => shape) as unknown as ExcalidrawElement[]) as unknown as Shape[];
  for (const [i, item] of sorted.entries()) {
    if (ordered[i]!.index === item.shape.index) continue;
    item.state.groups.set("index", [stampOf(item.state, "index")[0] + 1, NOBODY]);
    change(item, { index: ordered[i]!.index });
  }

  const marks = new Map<string, ShapeMarks>();
  const elements = sorted.map((item) => {
    const shape = finish(item);
    const mark = writeMarks(item.state, shape);
    if (mark) marks.set(shape.id, mark);
    return shape;
  });

  const [stampA, stampB] = [a.marks?.background ?? ([0, 0] as const), b.marks?.background ?? ([0, 0] as const)];
  const [colorA, colorB] = [a.appState.viewBackgroundColor, b.appState.viewBackgroundColor];
  const fromB = isSameStamp(stampA, stampB) ? colorB < colorA : isNewer(stampB, stampA);
  const background = laterStamp(stampA, stampB);
  const page = withMarks({ ...a, folio: mergeHeads(a.folio, b.folio), elements: elements as unknown as ExcalidrawElement[], appState: { viewBackgroundColor: fromB ? colorB : colorA } }, marks, background[0] ? background : undefined);
  const isOld = !fromB && isSame(page.folio, a.folio) && isSame(page.marks, a.marks) && elements.length === a.elements.length && elements.every((shape, i) => shape === (a.elements[i] as unknown));
  return { page: isOld ? a : page, lost: sorted.flatMap(({ lost }) => (lost ? [lost as unknown as ExcalidrawElement] : [])), isReplaced: sorted.some(({ isReplaced }) => isReplaced) };
}

/** The page as it would be if the other side had won: `lost` in it instead of what's there now. */
export function withLost(page: PageFile, lost: readonly ExcalidrawElement[]): PageFile {
  const others = new Map(lost.map((shape) => [shape.id, shape]));
  return { ...page, elements: page.elements.map((element) => others.get(element.id) ?? element) };
}

/** Gives a merged shape the version and nonce by which everything else tells whether it changed. */
function finish({ shape, state, a, b }: Item): Shape {
  const { version } = state;
  const isLike = (side?: Shape) => !!side && side.version === version && [...new Set([...Object.keys(side), ...Object.keys(shape)])].every((name) => ["version", "versionNonce", "updated"].includes(name) || isSame(side[name], shape[name]));
  const like = [a, b].filter((side): side is Shape => isLike(side));
  const versionNonce = like.length ? Math.min(...like.map((side) => side.versionNonce)) : hash(canonical({ ...shape, version: 0, versionNonce: 0, updated: 0 }));
  const updated = Math.max(a?.updated ?? 0, b?.updated ?? 0);
  if (a && like[0] === a && a.versionNonce === versionNonce && a.updated === updated) return a;
  return { ...shape, version, versionNonce, updated };
}
