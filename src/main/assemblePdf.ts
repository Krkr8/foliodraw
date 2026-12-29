import { readFile } from "node:fs/promises";
import { degrees, ParseSpeeds, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFPage, PDFPageLeaf, PDFRef, PDFStream } from "@cantoo/pdf-lib";

export interface FinalPage {
  /** A page of a PDF, counted from 1, that's taken as it is. The app sees `of` pages in that PDF. */
  original?: { path: string; page: number; of: number };
  /** Has something printed: over the original, or as a page of its own. The printed pages are in the same order. */
  printed: boolean;
}

export interface Assembly {
  parts: readonly Uint8Array[];
  title: string;
  /** Without it, the printed pages are the whole file. */
  pages?: readonly FinalPage[];
}

const PARENT = PDFName.of("Parent");
const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest, password: "" });

/**
 * Makes one PDF. The file most pages come from is the base and is changed only
 * where needed, so its links, chapters and forms go on working.
 */
export async function assemblePdf({ parts, title, pages }: Assembly): Promise<Uint8Array> {
  const prints = (await Promise.all(parts.map(load))).flatMap((part) => part.getPages());
  const wanted = pages ?? prints.map((): FinalPage => ({ printed: true }));

  const uses = new Map<string, Set<number>>();
  for (const { original } of wanted) if (original) uses.set(original.path, (uses.get(original.path) ?? new Set()).add(original.page));
  const [basePath] = [...uses].sort(([, a], [, b]) => b.size - a.size)[0] ?? [];
  const files = new Map<string, PDFDocument>();
  for (const path of uses.keys()) files.set(path, await load(await readFile(path)));
  const base = basePath === undefined ? await PDFDocument.create() : files.get(basePath)!;
  if (basePath === undefined) base.setCreator("FolioDraw");
  if (!base.getTitle()?.trim()) base.setTitle(title);

  const own = basePath === undefined ? [] : base.getPages();
  const used = new Set<PDFPage>();
  const result: (PDFPage | undefined)[] = [];
  /** Pages that have to be copied, by the file they're in: together, so they share fonts and pictures. */
  const copies = new Map<PDFDocument, { at: number; index: number }[]>();
  const copy = (at: number, from: PDFDocument, index: number) => copies.set(from, [...(copies.get(from) ?? []), { at, index }]);
  const overlays: { at: number; print: PDFPage }[] = [];
  let nextPrint = 0;
  for (const [at, { original, printed }] of wanted.entries()) {
    const print = printed ? prints[nextPrint++] : undefined;
    if (printed && !print) throw new Error("A printed page is missing");
    if (original) {
      const from = files.get(original.path)!;
      const page = from.getPages()[original.page - 1];
      // Damaged pages are left out here, and the numbers of those after them would be wrong.
      if (!page || from.getPageCount() !== original.of) throw new Error("The PDF's pages can't be told apart");
      if (from === base && !used.has(page)) {
        used.add(page);
        result[at] = page;
      } else copy(at, from, original.page - 1);
      if (print) overlays.push({ at, print });
    } else if (print) copy(at, print.doc, print.doc.getPages().indexOf(print));
  }
  for (const [from, places] of copies) {
    // A page's copies made at the same time would share what's on them, so what's written on one would be on the other.
    for (let left = places; left.length; ) {
      const now = left.filter(({ index }, i) => left.findIndex((other) => other.index === index) === i);
      left = left.filter((place) => !now.includes(place));
      const copied = await base.copyPages(from, now.map(({ index }) => index));
      for (const [i, { at }] of now.entries()) result[at] = copied[i]!;
    }
  }
  if (overlays.length) {
    const embedded = await base.embedPages(overlays.map(({ print }) => print));
    for (const [i, { at }] of overlays.entries()) {
      const page = result[at]!;
      page.drawPage(embedded[i]!, { ...cornerOf(page, embedded[i]!.height), xScale: 1 / unitOf(page), yScale: 1 / unitOf(page) });
    }
  }

  arrange(base, result.map((page) => page!), own.filter((page) => !used.has(page)));
  await base.flush();
  sweep(base);
  return base.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
}

/** How many points one unit of the page is. */
const unitOf = (page: PDFPage) => {
  const unit = page.node.lookup(PDFName.of("UserUnit"));
  return unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1;
};

/** The part of the page that's shown: its crop box, as far as that's on the paper. */
function shownBox(page: PDFPage) {
  const [media, crop] = [page.getMediaBox(), page.getCropBox()].map(({ x, y, width, height }) => ({
    left: Math.min(x, x + width),
    right: Math.max(x, x + width),
    bottom: Math.min(y, y + height),
    top: Math.max(y, y + height),
  })) as [Box, Box];
  const both = { left: Math.max(media.left, crop.left), right: Math.min(media.right, crop.right), bottom: Math.max(media.bottom, crop.bottom), top: Math.min(media.top, crop.top) };
  return both.right > both.left && both.top > both.bottom ? both : media;
}
interface Box {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

/** Where the lower left corner of a print goes, so that its upper left one is where the page's is when it's shown, and how it's turned. */
function cornerOf(page: PDFPage, printHeight: number) {
  const { left, right, bottom, top } = shownBox(page);
  const height = printHeight / unitOf(page);
  const turned = ((page.getRotation().angle % 360) + 360) % 360;
  const [x, y] = ({ 90: [left + height, bottom], 180: [right, bottom + height], 270: [right - height, top] } as Record<number, [number, number]>)[turned] ?? [left, top - height];
  return { x, y, rotate: degrees(turned) };
}

/** Gives the document these pages in this order. */
function arrange(pdf: PDFDocument, pages: readonly PDFPage[], removed: readonly PDFPage[]) {
  const { context, catalog } = pdf;
  for (const { node } of pages) {
    // What a page has from the groups it was in, which go away.
    for (const name of PDFPageLeaf.InheritableEntries) {
      const value = node.getInheritableAttribute(PDFName.of(name));
      if (value) node.set(PDFName.of(name), value);
    }
  }
  const tree = context.register(context.obj({ Type: "Pages", Kids: pages.map(({ ref }) => ref), Count: pages.length }));
  for (const { node } of pages) node.set(PARENT, tree);
  // Links to pages that aren't there any more lead nowhere, instead of keeping them in the file.
  for (const { ref } of removed) context.delete(ref);
  catalog.set(PDFName.of("Pages"), tree);
}

/** Removes everything that nothing leads to. What was on deleted pages mustn't stay hidden in the file. */
function sweep({ context }: PDFDocument) {
  const { Root, Info, Encrypt, ID } = context.trailerInfo;
  const seen = new Set<PDFRef>();
  const waiting: (PDFObject | undefined)[] = [Root, Info, Encrypt, ID];
  while (waiting.length) {
    const object = waiting.pop();
    if (object instanceof PDFRef) {
      if (seen.has(object)) continue;
      seen.add(object);
      waiting.push(context.lookup(object));
    } else if (object instanceof PDFDict) waiting.push(...object.values());
    else if (object instanceof PDFStream) waiting.push(object.dict);
    else if (object instanceof PDFArray) for (let i = 0; i < object.size(); i++) waiting.push(object.get(i));
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!seen.has(ref)) context.delete(ref);
}
