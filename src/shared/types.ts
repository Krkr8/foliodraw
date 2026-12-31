import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Counts, PageMarks } from "./marks";

/**
 * A detail that two devices may change: the value, a counter that goes up
 * with every change, and the device that made it. The higher counter wins,
 * then the higher device id.
 */
export interface Stamped<T> {
  v: T;
  n: number;
  d: string;
}

/** A "pdf" is a notebook that was made from a PDF. */
export type DocumentKind = "whiteboard" | "notebook" | "pdf";
/** Where a notebook's margin is, and with it which way its pages turn. */
export type Side = "left" | "right";
export type PaperStyle = "blank" | "grid" | "lines" | "dots";
/** 96 units are one inch. */
export interface PageSize {
  width: number;
  height: number;
}

/** `<name>.folio/document.json` */
export interface DocumentFile {
  format: 1;
  id: string;
  kind: DocumentKind;
  createdAt: number;
  /** Not in whiteboards. `size` is for new pages. */
  notebook?: { side: Stamped<Side>; paper: Stamped<PaperStyle>; size: Stamped<PageSize> };
}

/** Everything about a page except what's drawn on it. */
export interface PageHead {
  format: 1;
  id: string;
  docId: string;
  /** Sorts pages; equal positions are ordered by page id. */
  position: Stamped<string>;
  deleted: Stamped<boolean>;
  /** Not in whiteboards, like `paper`. */
  size?: Stamped<PageSize>;
  /** null: the same as the notebook's. */
  paper?: Stamped<PaperStyle | null>;
  /** What's printed on it. Never changes. */
  pdf?: PdfPlace;
  /** How often each device changed what's on it. */
  edits?: Counts;
  /** The changes that whoever deleted it had seen. */
  seen?: Counts;
}

/** A page of a PDF in the document's `assets` folder, counted from 1. */
export interface PdfPlace {
  file: string;
  page: number;
}

/** `<name>.folio/pages/<id>.json`: an Excalidraw file with a `folio` block. */
export interface PageFile {
  type: "excalidraw";
  version: 2;
  source: "foliodraw";
  folio: PageHead;
  /** Includes shapes marked as deleted; sync needs them. In notebooks, 0, 0 is the page's top left corner. */
  elements: readonly ExcalidrawElement[];
  appState: { viewBackgroundColor: string };
  /** Always empty: images are in the `assets` folder. */
  files: Record<string, never>;
  /** Who changed what, for sync. */
  marks?: PageMarks;
}

export interface FolderNode {
  type: "folder";
  name: string;
  path: string;
  children: TreeNode[];
}
export interface DocumentNode {
  type: "document";
  name: string;
  path: string;
  id: string;
  kind: DocumentKind;
  /** When a page was last saved. */
  modified: number;
}
export type TreeNode = FolderNode | DocumentNode;

export interface OpenDocument {
  path: string;
  document: DocumentFile;
  /** In order, without the deleted ones. */
  pages: PageHead[];
  /** Files that aren't this document's pages, such as a sync program's second copies. */
  skipped: string[];
  /** Ids of pages whose files are there but can't be read right now. */
  unreadable: string[];
}

export interface LoadedPage {
  page: PageFile;
  /** Stands for what the file held. Goes back to `writePage`. */
  rev: string;
  /** The page was damaged, and an earlier version took its place. */
  recovered: boolean;
}

/** A page whose details changed. */
export interface PageChange {
  head: PageHead;
  rev: string;
  /** What `rev` replaced, for a page that was already there. */
  was?: string;
}

/** `time` is when it was deleted, or changed after that. */
export interface DeletedPage {
  head: PageHead;
  time: number;
}

/** `conflict` is what another program put there; nothing was written then. */
export type SaveResult = { rev: string } | { conflict: PageFile; rev: string };

/** An earlier version of a page. */
export interface Version {
  id: string;
  time: number;
  /** Two devices changed the same thing. This is what the page would be if the other one had won. */
  isConflict?: true;
}

export interface Asset {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface AssetPart {
  bytes: Uint8Array<ArrayBuffer>;
  /** Of the whole file. */
  size: number;
}
