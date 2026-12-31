import { readFile } from "node:fs/promises";
import { degrees, ParseSpeeds, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFObjectCopier, PDFPage, PDFPageLeaf, PDFRef, PDFStream } from "@cantoo/pdf-lib";
import { mergeFields, type Place } from "./formFields";
import { destinations, removePages } from "./removePages";
import { makeSearchable } from "./rightToLeft";

export interface FinalPage {
  /** A page of a PDF, counted from 1, that's taken as it is. The app sees `of` pages in that PDF. */
  original?: { path: string; page: number; of: number };
  /** Has something printed: over the original, or as a page of its own. The printed pages are in the same order. */
  printed: boolean;
  /**
   * Where something is written, in points from the top left corner of the page
   * as it's shown: left, top, right, bottom. Without it, anywhere.
   */
  ink?: readonly (readonly [number, number, number, number])[];
}

export interface Assembly {
  parts: readonly Uint8Array[];
  title: string;
  /** Without it, the printed pages are the whole file. */
  pages?: readonly FinalPage[];
}

const PARENT = PDFName.of("Parent");
const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest, password: "" });
/** What was printed. Text that can't be made searchable stays as it is: half changed, it could look wrong. */
async function loadPrinted(bytes: Uint8Array) {
  const pdf = await load(bytes);
  try {
    makeSearchable(pdf);
    return pdf;
  } catch {
    return load(bytes);
  }
}

/**
 * Makes one PDF. The file most pages come from is the base and is changed only
 * where needed, so its links, chapters and forms go on working.
 */
export async function assemblePdf({ parts, title, pages }: Assembly): Promise<Uint8Array> {
  const printed = await Promise.all(parts.map(loadPrinted));
  const prints = printed.flatMap((part) => part.getPages());
  const wanted = pages ?? prints.map((): FinalPage => ({ printed: true }));

  const uses = new Map<string, Set<number>>();
  for (const { original } of wanted) if (original) uses.set(original.path, (uses.get(original.path) ?? new Set()).add(original.page));
  const [basePath] = [...uses].sort(([, a], [, b]) => b.size - a.size)[0] ?? [];
  const files = new Map<string, PDFDocument>();
  for (const path of uses.keys()) files.set(path, await load(await readFile(path)));
  const base = basePath === undefined ? await PDFDocument.create() : files.get(basePath)!;
  if (basePath === undefined) base.setCreator("FolioDraw");
  if (!base.getTitle()?.trim()) base.setTitle(title);

  const result: (PDFPage | undefined)[] = [];
  /** Which pages are taken from each file, and where they go. */
  const places = new Map<PDFDocument, Map<PDFPage, number[]>>([[base, new Map()]]);
  const overlays: { at: number; print: PDFPage; ink: FinalPage["ink"] }[] = [];
  let nextPrint = 0;
  for (const [at, { original, printed, ink }] of wanted.entries()) {
    const print = printed ? prints[nextPrint++] : undefined;
    if (printed && !print) throw new Error("A printed page is missing");
    let page = print;
    if (original) {
      const from = files.get(original.path)!;
      page = from.getPages()[original.page - 1];
      // Damaged pages are left out here, and the numbers of those after them would be wrong.
      if (!page || from.getPageCount() !== original.of) throw new Error("The PDF's pages can't be told apart");
      if (print) overlays.push({ at, print, ink });
    }
    if (!page) continue;
    const taken = places.get(page.doc) ?? new Map<PDFPage, number[]>();
    places.set(page.doc, taken.set(page, [...(taken.get(page) ?? []), at]));
  }

  const isUnchanged = wanted.length === base.getPageCount() && wanted.every(({ original }, at) => original?.path === basePath && original?.page === at + 1);
  // Its numbers would be on the wrong pages.
  if (!isUnchanged) base.catalog.delete(PDFName.of("PageLabels"));
  // In a page's copy, fields would answer to the same name as in the original.
  const everywhere = () => true;
  for (const [from, taken] of places) {
    const pages = [...taken.keys()];
    if (from !== base && !pages.length) continue;
    removePages(from, pages);
    const copied = from === base ? pages : await copyInto(base, from, pages);
    for (const [i, [first, ...others]] of [...taken.values()].entries()) {
      result[first!] = copied[i]!;
      for (const at of others) {
        const twin = duplicate(copied[i]!);
        await mergeFields(base, twin, everywhere, true);
        result[at] = twin;
      }
    }
  }
  if (overlays.length) {
    const embedded = await base.embedPages(overlays.map(({ print }) => print));
    for (const [i, { at, ink }] of overlays.entries()) {
      const page = result[at]!;
      separate(page.node);
      await mergeFields(base, page, (place) => !ink || isUnder(ink, place, page));
      page.drawPage(embedded[i]!, { ...cornerOf(page, embedded[i]!.height), xScale: 1 / unitOf(page), yScale: 1 / unitOf(page) });
    }
  }

  arrange(base, result.map((page) => page!));
  await base.flush();
  sweep(base);
  return base.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
}

/** Copies pages from another file. Links between them go on working. */
async function copyInto(pdf: PDFDocument, from: PDFDocument, pages: readonly PDFPage[]): Promise<PDFPage[]> {
  const find = destinations(from);
  for (const page of pages) {
    separate(page.node);
    // The form they belong to doesn't come along.
    await mergeFields(from, page, () => true, true);
    const annotations = page.node.Annots()?.asArray() ?? [];
    const kept = annotations.filter((ref) => {
      const annotation = from.context.lookup(ref);
      if (!(annotation instanceof PDFDict) || annotation.lookup(PDFName.of("Subtype")) === PDFName.of("Widget")) return false;
      annotation.delete(PDFName.of("StructParent"));
      const place = find(annotation);
      if (place) {
        // By its page: names are only known in their own file.
        annotation.delete(PDFName.of("A"));
        annotation.set(PDFName.of("Dest"), place);
      }
      return true;
    });
    if (annotations.length) page.node.set(PDFName.of("Annots"), from.context.obj(kept));
    for (const name of ["StructParents", "B"]) page.node.delete(PDFName.of(name));
  }
  await from.flush();
  const copier = PDFObjectCopier.for(from.context, pdf.context);
  return pages.map(({ ref }) => {
    const copy = copier.copy(ref);
    return PDFPage.of(pdf.context.lookup(copy, PDFDict) as PDFPageLeaf, copy, pdf);
  });
}

/** The same page once more. It shares pictures and fonts, but nothing that's drawn or written on one of them later. */
function duplicate({ node, doc }: PDFPage): PDFPage {
  const { context } = doc;
  const copy = node.clone();
  separate(copy);
  const ref = context.register(copy);
  const twins = new Map<PDFObject, PDFRef>();
  for (const old of node.Annots()?.asArray() ?? []) {
    const annotation = context.lookup(old);
    if (annotation instanceof PDFDict) twins.set(old, context.register(annotation.clone(context)));
  }
  for (const twin of twins.values()) {
    const annotation = context.lookup(twin, PDFDict);
    annotation.set(PDFName.of("P"), ref);
    for (const name of ["Popup", "Parent", "IRT"]) {
      const other = annotation.get(PDFName.of(name));
      if (other && twins.has(other)) annotation.set(PDFName.of(name), twins.get(other)!);
    }
    annotation.delete(PDFName.of("StructParent"));
  }
  if (twins.size) copy.set(PDFName.of("Annots"), context.obj([...twins.values()]));
  for (const name of ["StructParents", "B"]) copy.delete(PDFName.of(name));
  return PDFPage.of(copy, ref, doc);
}

/** Gives a page lists of its own, since pages often share them, before something is added to it. */
function separate(node: PDFPageLeaf): void {
  const { context } = node;
  const copyOf = (dict: PDFObject | undefined) => (dict instanceof PDFDict ? PDFDict.fromMapWithContext(new Map(dict.entries()), context) : null);
  const contents = node.Contents();
  if (contents instanceof PDFArray) node.set(PDFName.of("Contents"), context.obj(contents.asArray()));
  const resources = copyOf(node.Resources());
  if (!resources) return;
  for (const kind of ["XObject", "Font", "ExtGState"]) {
    const entries = copyOf(resources.lookup(PDFName.of(kind)));
    if (entries) resources.set(PDFName.of(kind), entries);
  }
  node.set(PDFName.of("Resources"), resources);
}

/** True if something is written on this place of the page. */
function isUnder(ink: NonNullable<FinalPage["ink"]>, place: Place, page: PDFPage): boolean {
  const { left, right, bottom, top } = shownBox(page);
  // The place as it's shown, from the top left corner.
  const [x1, y1, x2, y2] = (
    {
      90: [place.bottom - bottom, place.left - left, place.top - bottom, place.right - left],
      180: [right - place.right, place.bottom - bottom, right - place.left, place.top - bottom],
      270: [top - place.top, right - place.right, top - place.bottom, right - place.left],
    } as Record<number, number[]>
  )[turnOf(page)] ?? [place.left - left, top - place.top, place.right - left, top - place.bottom];
  const unit = unitOf(page);
  return ink.some(([fromX, fromY, toX, toY]) => toX > x1! * unit && fromX < x2! * unit && toY > y1! * unit && fromY < y2! * unit);
}

/** How many points one unit of the page is. */
const unitOf = (page: PDFPage) => {
  const unit = page.node.lookup(PDFName.of("UserUnit"));
  return unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1;
};

const turnOf = (page: PDFPage) => ((page.getRotation().angle % 360) + 360) % 360;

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
  const turned = turnOf(page);
  const [x, y] = ({ 90: [left + height, bottom], 180: [right, bottom + height], 270: [right - height, top] } as Record<number, [number, number]>)[turned] ?? [left, top - height];
  return { x, y, rotate: degrees(turned) };
}

/** Gives the document these pages in this order. */
function arrange({ context, catalog }: PDFDocument, pages: readonly PDFPage[]) {
  const tree = context.register(context.obj({ Type: "Pages", Kids: pages.map(({ ref }) => ref), Count: pages.length }));
  for (const { node } of pages) node.set(PARENT, tree);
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
