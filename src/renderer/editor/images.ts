import type { ExcalidrawElement, FileId } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, BinaryFiles, DataURL } from "@excalidraw/excalidraw/types";

const { vault } = window.folio;

const imageIds = (elements: readonly ExcalidrawElement[], includeDeleted: boolean) => [
  ...new Set(elements.flatMap((element) => (element.type === "image" && element.fileId && (includeDeleted || !element.isDeleted) ? [element.fileId] : []))),
];

/** Keeps images as files of their own, next to the pages that use them. */
export class ImageStore {
  private readonly stored = new Set<FileId>();
  /** Kept here because Excalidraw forgets its images when another document opens. */
  private readonly waiting = new Map<FileId, BinaryFileData>();
  /** Images whose content FolioDraw can't get at. */
  readonly unsavable = new Set<FileId>();

  /** Takes over new images right away. */
  collect(elements: readonly ExcalidrawElement[], files: BinaryFiles): void {
    for (const id of imageIds(elements, true)) {
      const file = files[id];
      if (!file || this.stored.has(id) || this.waiting.has(id)) continue;
      // Only a link to a picture on the web, or an id that can't be a file name.
      if (!file.dataURL.startsWith("data:") || !/^[\w-]{1,128}$/.test(id)) this.unsavable.add(id);
      else this.waiting.set(id, file);
    }
  }

  /** Writes the new images. */
  async save(docPath: string): Promise<void> {
    for (const [id, file] of this.waiting) {
      const bytes = new Uint8Array(await (await fetch(file.dataURL)).arrayBuffer());
      await vault.addAsset(docPath, id, file.mimeType, bytes);
      this.stored.add(id);
      this.waiting.delete(id);
    }
  }

  /** Reads the images a page shows that Excalidraw doesn't have yet. */
  async load(docPath: string, elements: readonly ExcalidrawElement[], have: BinaryFiles = {}): Promise<BinaryFileData[]> {
    const wanted = imageIds(elements, false).filter((id) => !have[id]);
    const loaded = await Promise.all(
      wanted.map(async (id): Promise<BinaryFileData[]> => {
        const waiting = this.waiting.get(id);
        if (waiting) return [waiting];
        try {
          const { mime, bytes } = await vault.readAsset(docPath, id);
          this.stored.add(id);
          return [{ id, mimeType: mime as BinaryFileData["mimeType"], dataURL: await toDataUrl(bytes, mime), created: Date.now() }];
        } catch {
          return []; // Excalidraw shows a placeholder for a missing image.
        }
      }),
    );
    return loaded.flat();
  }
}

function toDataUrl(bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<DataURL> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as DataURL);
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: mime }));
  });
}
