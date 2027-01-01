import { covers, joinCounts, type Counts } from "../../shared/marks";
import { mergeNotebook, newest } from "../../shared/stamped";
import type { DocumentFile, DocumentKind, Stamped } from "../../shared/types";
import { isId } from "../vault/ids";
import { checkName } from "../vault/names";

/** Where a document is, without the ending of its folder. */
export interface Place {
  /** With `/` between names; empty for the vault itself. */
  folder: string;
  name: string;
}

/** What all devices agree on about a document. */
export interface Info {
  kind: DocumentKind;
  createdAt: number;
  notebook?: DocumentFile["notebook"];
  place: Stamped<Place>;
  trashed: Stamped<boolean>;
  /** How often each device changed what's in it. */
  changes: Counts;
  /** The changes that whoever deleted it had seen. */
  seen: Counts;
  /** How often each device took its files out of the storage because it was in the trash for so long. */
  cleared?: Counts;
}

/** What a device has uploaded or knows to be in the storage, with digests. */
export interface Listing {
  /** Only those it uploaded itself. */
  pages: Record<string, string>;
  lists: Record<string, string>;
  /** By file name. */
  assets: Record<string, string>;
}

/** `documents/<docId>/<device>.json` */
export interface DocumentCopy extends Info, Listing {
  format: 1;
  id: string;
  /** Keys of files that this device has been looking for in vain. Whoever has them brings them back. */
  missing?: string[];
}

/** `devices/<device>.json` */
export interface DeviceFile {
  format: 1;
  id: string;
  /** The digest of each `documents/<docId>/<device>.json`. */
  documents: Record<string, string>;
}

export const NO_LISTING: Listing = { pages: {}, lists: {}, assets: {} };

type Check = (value: unknown) => boolean;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const isOneOf = (...values: unknown[]): Check => (value) => values.includes(value);
const isLength: Check = (value) => Number.isFinite(value) && (value as number) > 0;
const isStamped = (value: unknown, isRight: Check) => isObject(value) && isRight(value.v) && isCount(value.n) && typeof value.d === "string";
const isCounts: Check = (value) => isObject(value) && Object.entries(value).every(([device, count]) => /^\d+$/.test(device) && isCount(count));
export const isAssetName = (name: string) => /^[\w-]{1,128}\.[a-z0-9]{1,8}$/.test(name);
const isListing = (value: unknown, isName: (name: string) => boolean) => isObject(value) && Object.entries(value).every(([name, digest]) => isName(name) && typeof digest === "string");

const isName = (name: string) => {
  try {
    return checkName(name) === name;
  } catch {
    return false;
  }
};
const isPlace: Check = (value) => isObject(value) && typeof value.name === "string" && isName(value.name) && typeof value.folder === "string" && (value.folder === "" || value.folder.split("/").every(isName));
const isNotebook: Check = (value) =>
  isObject(value) &&
  isStamped(value.side, isOneOf("left", "right")) &&
  isStamped(value.paper, isOneOf("blank", "grid", "lines", "dots")) &&
  isStamped(value.size, (size) => isObject(size) && isLength(size.width) && isLength(size.height));

function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** Reads another device's copy of a document; null if anything about it is wrong. */
export function readCopy(bytes: Uint8Array, docId: string): DocumentCopy | null {
  const value = parse(bytes);
  const isRight =
    isObject(value) &&
    value.format === 1 &&
    value.id === docId &&
    isOneOf("whiteboard", "notebook", "pdf")(value.kind) &&
    Number.isFinite(value.createdAt) &&
    (value.notebook === undefined ? value.kind === "whiteboard" : isNotebook(value.notebook)) &&
    isStamped(value.place, isPlace) &&
    isStamped(value.trashed, (v) => typeof v === "boolean") &&
    isCounts(value.changes) &&
    isCounts(value.seen) &&
    (value.cleared === undefined || isCounts(value.cleared)) &&
    isListing(value.pages, isId) &&
    isListing(value.lists, isId) &&
    isListing(value.assets, isAssetName) &&
    (value.missing === undefined || (Array.isArray(value.missing) && value.missing.every((key) => typeof key === "string")));
  return isRight ? (value as unknown as DocumentCopy) : null;
}

/** null if it isn't complete yet, or not a device's file. */
export function readDevice(bytes: Uint8Array, id: string): DeviceFile | null {
  const value = parse(bytes);
  return isObject(value) && value.format === 1 && value.id === id && isListing(value.documents, isId) ? (value as unknown as DeviceFile) : null;
}

/** A document that was deleted by someone who didn't know all of it comes back. Every device finds that out by itself. */
export function withoutBlindDeletion(info: Info): Info {
  if (!info.trashed.v || covers(info.seen, info.changes)) return info;
  return { ...info, trashed: { v: false, n: info.trashed.n + 1, d: "" } };
}

/** The same on every device, in whatever order they come. */
export function mergeInfo(a: Info, b: Info): Info {
  const notebook = a.notebook && b.notebook ? mergeNotebook(a.notebook, b.notebook) : (a.notebook ?? b.notebook);
  return withoutBlindDeletion({
    kind: a.kind,
    createdAt: a.createdAt,
    ...(notebook && { notebook }),
    place: newest(a.place, b.place),
    trashed: newest(a.trashed, b.trashed),
    changes: joinCounts(a.changes, b.changes),
    seen: joinCounts(a.seen, b.seen),
    ...((a.cleared || b.cleared) && { cleared: joinCounts(a.cleared, b.cleared) }),
  });
}
