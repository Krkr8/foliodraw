import type { Settings } from "./settings";
import type {
  Asset,
  AssetPart,
  DeletedPage,
  DocumentFile,
  DocumentKind,
  LoadedPage,
  OpenDocument,
  PageChange,
  PageFile,
  PageSize,
  PdfPlace,
  PaperStyle,
  SaveResult,
  Side,
  TreeNode,
  Version,
} from "./types";
import type { SyncPreview, SyncView } from "./sync";
import type { UpdateStatus } from "./update";

/** Stops listening. */
export type Unsubscribe = () => void;

/** A page to print. The SVG fills it. */
export interface PrintPage {
  svg: string;
  size: PageSize;
}

/** A page of the PDF to make: one of a PDF in the document, one that was printed, or what was printed over the other. */
export interface FinalPdfPage {
  /** `of` is how many pages that PDF has. */
  pdf?: PdfPlace & { of: number };
  printed: boolean;
  /** Where something is written on a page of a PDF, in points from its top left corner: left, top, right, bottom. */
  ink?: [number, number, number, number][];
}

/** A PDF that's ready. It waits on the disk until `saveAs` takes it. */
export interface FinishedPdf {
  id: string;
  size: number;
}

/** What the interface can ask of the main process, as `window.folio`. */
export interface FolioBridge {
  /** True only in the end-to-end tests. */
  isTest: boolean;
  /** Stands for this device in the notes about who changed what. Each vault has its own. */
  device(): number;
  version(): Promise<string>;
  /**
   * `save` runs before the window closes. If it fails or takes long, the user is
   * asked what to do. After it, the app waits for `finish`, without its window.
   */
  onBeforeClose(save: () => Promise<void>, finish: () => Promise<void>): Unsubscribe;
  /** Lets go of pictures Chromium no longer needs. The next frame can take a little longer. */
  freeMemory(): Promise<void>;
  /** Asks where to save a file and saves it there; false if the user changes their mind. */
  saveAs(name: string, content: Uint8Array | FinishedPdf): Promise<boolean>;
  pdf: {
    /** Makes a PDF with one page for each of these. All of them are in memory at once. */
    print(pages: PrintPage[]): Promise<Uint8Array>;
    /** One PDF from everything that was printed for it, in the same order; with `over`, also from the pages of a document's PDFs. */
    finish(parts: Uint8Array[], title: string, over?: { docPath: string; pages: FinalPdfPage[] }): Promise<FinishedPdf>;
    /** Throws one away that nobody will save. */
    discard(finished: FinishedPdf): Promise<void>;
  };
  /** Excalidraw's shape library. */
  library: {
    get(): Promise<unknown[]>;
    set(items: unknown[]): Promise<void>;
  };
  settings: {
    get(): Promise<Settings>;
    set(changes: Partial<Settings>): Promise<Settings>;
  };
  /** The user's folder of documents. Paths are relative to it and use `/`. */
  vault: {
    /** The folder in use, or null before one is chosen. */
    root(): Promise<string | null>;
    /** The chosen folder if it isn't there right now, for example on an unplugged drive. */
    missing(): Promise<string | null>;
    /** Looks for the chosen folder again; true if it's there. */
    find(): Promise<boolean>;
    /** A good place for a first vault. */
    suggested(): Promise<string>;
    /** Asks for a folder; null if the user changes their mind. */
    pick(): Promise<string | null>;
    /** Uses this folder from now on, and creates it if needed. */
    use(folder: string): Promise<void>;
    tree(): Promise<TreeNode[]>;
    createFolder(parent: string, name: string): Promise<string>;
    createDocument(parent: string, name: string, kind?: DocumentKind): Promise<string>;
    /** Makes a document from a PDF, with a page for each of these sizes. A name that can't be used or is taken gets changed. */
    importPdf(parent: string, name: string, file: File, pages: PageSize[]): Promise<string>;
    open(path: string): Promise<OpenDocument>;
    /** Where the document with this id is now, or null. */
    pathOf(docId: string): Promise<string | null>;
    readPage(docPath: string, pageId: string): Promise<LoadedPage>;
    /** What a page's file holds, for a picture of it; empty for a page nobody has changed. */
    pageText(docPath: string, pageId: string): Promise<string>;
    /** Null if the page's file still holds what `rev` stands for. */
    readPageIfChanged(docPath: string, pageId: string, rev: string): Promise<LoadedPage | null>;
    /** Saves a page, unless its file no longer holds what `rev` stands for. */
    writePage(docPath: string, page: PageFile, rev: string): Promise<SaveResult>;
    /** Adds a page to a notebook, after another one or as the first. The new page comes first in the result; others may have moved. */
    addPage(docPath: string, after: string | null, details?: { size?: PageSize; paper?: PaperStyle | null }): Promise<[PageChange, ...PageChange[]]>;
    /** Adds a page for each page of a PDF, after another page or first. They come first in the result; others may have moved. */
    insertPdf(docPath: string, after: string | null, file: File, pages: PageSize[]): Promise<PageChange[]>;
    /** The last one deleted comes first. `changePage` brings them back. */
    deletedPages(docPath: string): Promise<DeletedPage[]>;
    /** Puts a page after another one, or first. Returns every page that got a new position. */
    movePage(docPath: string, pageId: string, after: string | null): Promise<PageChange[]>;
    changePage(docPath: string, pageId: string, changes: { deleted?: boolean; paper?: PaperStyle | null }): Promise<PageChange>;
    changeNotebook(docPath: string, changes: { side?: Side; paper?: PaperStyle; size?: PageSize }): Promise<DocumentFile>;
    /** Earlier versions of a page, the newest first. */
    versions(pageId: string): Promise<Version[]>;
    readVersion(pageId: string, id: string): Promise<PageFile>;
    /** Adds this page to its history; `isConflict` for one that lost against another device's. */
    keepVersion(page: PageFile, isConflict?: boolean): Promise<void>;
    addAsset(docPath: string, fileId: string, mime: string, bytes: Uint8Array): Promise<void>;
    readAsset(docPath: string, fileId: string): Promise<Asset>;
    /** The bytes from `from` up to `to`, or to the file's end. */
    readAssetPart(docPath: string, fileId: string, from: number, to: number): Promise<AssetPart>;
    rename(path: string, name: string): Promise<string>;
    move(path: string, folder: string): Promise<string>;
    trash(path: string): Promise<void>;
    /** Documents opened on this device, the last one first ("" if none was open). */
    recent(): Promise<string[]>;
    /** Remembers which document is open. */
    opened(path: string | null): Promise<void>;
    /** Paths that something other than FolioDraw's own saving changed. */
    onChange(listener: (paths: string[]) => void): Unsubscribe;
  };
  sync: {
    get(): Promise<SyncView>;
    /** What turning it on with this folder would do. Rejects with a message for the user if it can't be used. */
    preview(folder: string): Promise<SyncPreview>;
    /** Opens Google's sign-in in the user's browser, and says what turning it on with that Drive would do. */
    signIn(): Promise<SyncPreview>;
    cancelSignIn(): Promise<void>;
    /** Turns it on, with the folder from `preview`, or without one with the Drive from `signIn`. */
    use(folder?: string): Promise<SyncView>;
    off(): Promise<SyncView>;
    now(): Promise<SyncView>;
    onChange(listener: (view: SyncView) => void): Unsubscribe;
    /** `save` runs before a document that another device deleted goes to the trash. */
    onSave(save: (path: string) => Promise<void>): Unsubscribe;
    /** It did. */
    onTrashed(listener: (path: string) => void): Unsubscribe;
  };
  update: {
    get(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    /** Installs and restarts, or opens the download page for `manual` copies. */
    install(): Promise<void>;
    onChange(listener: (status: UpdateStatus) => void): Unsubscribe;
  };
}

declare global {
  interface Window {
    folio: FolioBridge;
  }
}
