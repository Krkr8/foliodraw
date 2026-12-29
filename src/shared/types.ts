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
  /** A page was damaged, and an earlier version took its place. */
  recovered: boolean;
}

/** An earlier version of a page. */
export interface Version {
  id: string;
  time: number;
}

export interface Asset {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}
