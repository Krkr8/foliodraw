import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFPage, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream, PDFString } from "@cantoo/pdf-lib";
import { removeFields } from "./formFields";

const name = (text: string) => PDFName.of(text);

/**
 * Takes pages out of a document, with everything about them that would stay
 * readable in the file: their fields, chapters, tags and pictures. Links to
 * them lead nowhere afterwards.
 */
export function removePages(pdf: PDFDocument, kept: readonly PDFPage[]): void {
  const { context, catalog } = pdf;
  for (const { node } of kept) {
    // What a page has from the groups it was in, which go away.
    for (const entry of PDFPageLeaf.InheritableEntries) {
      const value = node.getInheritableAttribute(name(entry));
      if (value) node.set(name(entry), value);
    }
  }
  const staying = new Set(kept);
  const removed = pdf.getPages().filter((page) => !staying.has(page));
  if (!removed.length) return;

  // Before the pages are gone: names have to be looked up.
  removeChapters(pdf, new Set(removed.map(({ ref }) => ref)));
  const annotationsOf = (pages: readonly PDFPage[]) => new Set(pages.flatMap(({ node }) => list(node.get(name("Annots")), pdf)));
  const needed = annotationsOf(kept);
  const unneeded = [...annotationsOf(removed)].filter((annotation) => !needed.has(annotation));
  removeFields(pdf, new Set(unneeded));
  for (const annotation of unneeded) if (annotation instanceof PDFRef) context.delete(annotation);
  for (const { ref } of removed) context.delete(ref);
  // Tags repeat what's on the pages, for all of them in one place.
  for (const entry of ["StructTreeRoot", "MarkInfo", "Threads"]) catalog.delete(name(entry));
  const trimmed = new Set<PDFObject>();
  for (const { node } of kept) trim(node, contentsOf(node), pdf, trimmed);
}

/** What's in an array, or nothing. */
function list(value: PDFObject | undefined, { context }: PDFDocument): PDFObject[] {
  const array = context.lookup(value);
  return array instanceof PDFArray ? array.asArray() : [];
}

function contentsOf(page: PDFPageLeaf): PDFStream[] {
  const contents = page.Contents();
  if (contents instanceof PDFArray) return contents.asArray().flatMap((part) => ((stream) => (stream instanceof PDFStream ? [stream] : []))(page.context.lookup(part)));
  return contents ? [contents] : [];
}

/** Every name in a content stream, and perhaps a few that aren't one. */
function namesIn(streams: readonly PDFStream[]): Set<string> {
  const names = new Set<string>();
  for (const stream of streams) {
    const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
    for (const [, written] of Buffer.from(bytes).toString("latin1").matchAll(/\/([^\s()<>[\]{}/%]+)/g)) names.add(name(written!).asString());
  }
  return names;
}

/**
 * Many programs give all pages the same list of pictures and fonts. Leaves
 * only those in it that this page needs, or this part of a page. If that can't
 * be found out, the list stays as it is.
 */
function trim(owner: PDFDict, streams: readonly PDFStream[], pdf: PDFDocument, done: Set<PDFObject>): void {
  const { context } = pdf;
  const resources = owner.lookup(name("Resources"));
  if (!(resources instanceof PDFDict)) return;
  const names = new Set<string>();
  /** Parts with a list of their own. */
  const parts: PDFStream[] = [];
  try {
    const seen = new Set<PDFObject>();
    const look = (content: readonly PDFStream[]) => {
      const fresh = [...namesIn(content)].filter((found) => !names.has(found));
      for (const found of fresh) names.add(found);
      for (const kind of ["XObject", "Pattern", "Font", "ExtGState"]) {
        const all = resources.lookup(name(kind));
        if (!(all instanceof PDFDict)) continue;
        for (const [key, value] of all.entries()) {
          const used = context.lookup(value);
          if (!used || seen.has(used) || !names.has(key.asString())) continue;
          seen.add(used);
          for (const part of drawnBy(used, context)) {
            // Without a list of its own, a part uses the page's.
            if (part.dict.has(name("Resources"))) parts.push(part);
            else look([part]);
          }
        }
      }
    };
    look(streams);
  } catch {
    return; // unknown compression, for example
  }
  const own = PDFDict.fromMapWithContext(new Map(resources.entries()), context);
  for (const kind of ["XObject", "Pattern", "Font", "Properties"]) {
    const all = resources.lookup(name(kind));
    if (!(all instanceof PDFDict)) continue;
    own.set(name(kind), PDFDict.fromMapWithContext(new Map(all.entries().filter(([key]) => names.has(key.asString()))), context));
  }
  owner.set(name("Resources"), own);
  for (const part of parts) {
    if (done.has(part)) continue;
    done.add(part);
    trim(part.dict, [part], pdf, done);
  }
}

/** The parts of a page that something in its lists draws. */
function drawnBy(used: PDFObject, context: PDFDocument["context"]): PDFStream[] {
  if (used instanceof PDFStream) return used.dict.lookup(name("Subtype")) === name("Image") ? [] : [used];
  if (!(used instanceof PDFDict)) return [];
  const mask = used.lookup(name("SMask"));
  const group = mask instanceof PDFDict ? mask.lookup(name("G")) : undefined;
  if (group instanceof PDFStream) return [group];
  const letters = used.lookup(name("CharProcs"));
  if (!(letters instanceof PDFDict) || used.has(name("Resources"))) return [];
  return letters.values().flatMap((value) => ((letter) => (letter instanceof PDFStream ? [letter] : []))(context.lookup(value)));
}

/** Removes the chapters that begin on these pages, unless others inside them stay. */
function removeChapters(pdf: PDFDocument, removed: ReadonlySet<PDFRef>): void {
  const { context, catalog } = pdf;
  const find = destinations(pdf);
  const seen = new Set<PDFRef>();
  /** How many chapters below this one are shown. */
  const prune = (parent: PDFDict): number => {
    const kept: { ref: PDFRef; chapter: PDFDict }[] = [];
    let shown = 0;
    for (let ref = parent.get(name("First")); ref instanceof PDFRef && !seen.has(ref); ) {
      seen.add(ref);
      const chapter = context.lookup(ref);
      if (!(chapter instanceof PDFDict)) break;
      const next = chapter.get(name("Next"));
      const inside = prune(chapter);
      const page = find(chapter)?.get(0);
      const isGone = page instanceof PDFRef && removed.has(page);
      if (isGone) for (const entry of ["Dest", "A"]) chapter.delete(name(entry));
      chapter.delete(name("SE"));
      if (!isGone || chapter.has(name("First"))) {
        kept.push({ ref, chapter });
        shown += 1 + Math.max(0, inside);
      }
      ref = next;
    }
    for (const entry of ["First", "Last", "Count"]) if (!kept.length) parent.delete(name(entry));
    if (!kept.length) return 0;
    parent.set(name("First"), kept[0]!.ref);
    parent.set(name("Last"), kept.at(-1)!.ref);
    for (const [i, { chapter }] of kept.entries()) {
      for (const [entry, other] of [["Prev", kept[i - 1]], ["Next", kept[i + 1]]] as const) {
        if (other) chapter.set(name(entry), other.ref);
        else chapter.delete(name(entry));
      }
    }
    // A negative number means closed.
    const count = parent.lookup(name("Count"));
    const total = count instanceof PDFNumber && count.asNumber() < 0 ? -shown : shown;
    parent.set(name("Count"), PDFNumber.of(total));
    return total;
  };
  const outlines = catalog.lookup(name("Outlines"));
  if (outlines instanceof PDFDict) prune(outlines);
}

/** Finds where a link or chapter of this document leads: an array that begins with the page. */
export function destinations(pdf: PDFDocument): (from: PDFDict) => PDFArray | undefined {
  const { context, catalog } = pdf;
  let named: Map<string, PDFObject> | undefined;
  const readNames = () => {
    named = new Map();
    const old = catalog.lookup(name("Dests"));
    if (old instanceof PDFDict) for (const [key, value] of old.entries()) named.set(key.asString().slice(1), value);
    const names = catalog.lookup(name("Names"));
    const waiting = [names instanceof PDFDict ? names.lookup(name("Dests")) : undefined];
    const seen = new Set<PDFObject>();
    while (waiting.length) {
      const node = waiting.pop();
      if (!(node instanceof PDFDict) || seen.has(node)) continue;
      seen.add(node);
      waiting.push(...list(node.get(name("Kids")), pdf).map((kid) => context.lookup(kid)));
      const pairs = list(node.get(name("Names")), pdf);
      for (let i = 0; i + 1 < pairs.length; i += 2) named.set(textOf(context.lookup(pairs[i])), pairs[i + 1]!);
    }
    return named;
  };
  const textOf = (value: PDFObject | undefined) => (value instanceof PDFString || value instanceof PDFHexString ? Buffer.from(value.asBytes()).toString("latin1") : value instanceof PDFName ? value.asString().slice(1) : "");
  return (from) => {
    const action = from.lookup(name("A"));
    let found = from.lookup(name("Dest"));
    if (!found && action instanceof PDFDict && action.lookup(name("S")) === name("GoTo")) found = action.lookup(name("D"));
    if (found && !(found instanceof PDFArray)) found = context.lookup((named ?? readNames()).get(textOf(found)));
    if (found instanceof PDFDict) found = found.lookup(name("D"));
    return found instanceof PDFArray ? found : undefined;
  };
}
