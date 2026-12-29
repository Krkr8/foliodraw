import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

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

/** `<name>.folio/document.json` */
export interface DocumentFile {
  format: 1;
  id: string;
  kind: "whiteboard";
  createdAt: number;
}

/** `<name>.folio/pages/<id>.json`: an Excalidraw file with a `folio` block. */
export interface PageFile {
  type: "excalidraw";
  version: 2;
  source: "foliodraw";
  folio: {
    format: 1;
    id: string;
    docId: string;
    /** Sorts pages; equal positions are ordered by page id. */
    position: Stamped<string>;
    deleted: Stamped<boolean>;
  };
  /** Includes shapes marked as deleted; sync needs them. */
  elements: readonly ExcalidrawElement[];
  appState: { viewBackgroundColor: string };
  /** Always empty: images are in the `assets` folder. */
  files: Record<string, never>;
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
  /** When a page was last saved. */
  modified: number;
}
export type TreeNode = FolderNode | DocumentNode;

export interface OpenDocument {
  path: string;
  document: DocumentFile;
  pages: PageFile[];
  /** What each page's file held when it was read, by page id. Goes back to `writePage`. */
  revs: Record<string, string>;
  /** A page was damaged, and an earlier version took its place. */
  recovered: boolean;
  /** Files that aren't this document's pages, such as a sync program's second copies. */
  skipped: string[];
}

export interface LoadedPage {
  page: PageFile;
  rev: string;
}

/** `conflict` is what another program put there; nothing was written then. */
export type SaveResult = { rev: string } | { conflict: PageFile; rev: string };

/** An earlier version of a page. */
export interface Version {
  id: string;
  time: number;
}

export interface Asset {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}
