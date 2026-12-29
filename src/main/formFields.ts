import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFPage, PDFRef, PDFStream, StandardFonts } from "@cantoo/pdf-lib";

const name = (text: string) => PDFName.of(text);
const HIDDEN = 2;
const NOT_SHOWN = 32;

/** Things on a page that readers draw over it, and that aren't see-through. */
const COVERING = ["Widget", "FreeText", "Stamp", "Square", "Circle", "Polygon"].map(name);

/** Removes fields, or their places on a page, from the document's form. */
export function removeFields(pdf: PDFDocument, gone: ReadonlySet<PDFObject>): void {
  const form = pdf.catalog.lookup(name("AcroForm"));
  if (!gone.size || !(form instanceof PDFDict)) return;
  const seen = new Set<PDFObject>();
  const removed = new Set<PDFObject>();
  /** False if nothing of the field is left. */
  const prune = (field: PDFObject): boolean => {
    if (seen.has(field)) return true;
    seen.add(field);
    const isGone = () => (removed.add(field), false);
    if (gone.has(field)) return isGone();
    const dict = pdf.context.lookup(field);
    const kids = dict instanceof PDFDict ? dict.lookup(name("Kids")) : undefined;
    if (!(kids instanceof PDFArray) || !kids.size()) return true;
    const left = kids.asArray().filter(prune);
    if (left.length === kids.size()) return true;
    (dict as PDFDict).set(name("Kids"), pdf.context.obj(left));
    return left.length > 0 || isGone();
  };
  for (const entry of ["Fields", "CO"]) {
    const fields = form.lookup(name(entry));
    if (!(fields instanceof PDFArray)) continue;
    form.set(name(entry), pdf.context.obj(fields.asArray().filter((field) => (entry === "Fields" ? prune(field) : !removed.has(field)))));
  }
  // The same form once more, in another format, with everything that was filled in.
  form.delete(name("XFA"));
}

/**
 * Makes fields a fixed part of the page, as they look now, so that they are
 * below what's written on them. `isWanted` gets their place on the page.
 */
export async function mergeFields(pdf: PDFDocument, page: PDFPage, isWanted: (place: Place) => boolean, isFieldsOnly = false): Promise<void> {
  const annotations = page.node.Annots();
  if (!annotations) return;
  const merged = new Set<PDFObject>();
  for (const ref of annotations.asArray()) {
    const annotation = pdf.context.lookup(ref);
    if (!(annotation instanceof PDFDict)) continue;
    const kind = annotation.lookup(name("Subtype"));
    if (!(kind instanceof PDFName) || !COVERING.includes(kind) || (isFieldsOnly && kind !== name("Widget"))) continue;
    // Only the edge of a shape covers anything if it isn't filled.
    if (["Square", "Circle", "Polygon"].map(name).includes(kind) && !annotation.has(name("IC"))) continue;
    const flags = annotation.lookup(name("F"));
    const place = placeOf(annotation.lookup(name("Rect")));
    if (!place || (flags instanceof PDFNumber && flags.asNumber() & (HIDDEN | NOT_SHOWN)) || !isWanted(place)) continue;
    if (!annotation.has(name("AP")) && kind === name("Widget")) await giveLook(pdf, annotation);
    if (!annotation.has(name("AP"))) continue;
    const look = lookOf(annotation);
    if (look) draw(page, look, place);
    merged.add(ref);
    const popup = annotation.get(name("Popup"));
    if (popup) merged.add(popup);
  }
  if (!merged.size) return;
  page.node.set(name("Annots"), pdf.context.obj(annotations.asArray().filter((ref) => !merged.has(ref))));
  removeFields(pdf, merged);
}

export interface Place {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

function placeOf(rect: PDFObject | undefined): Place | null {
  const [a, b, c, d] = numbers(rect, 4) ?? [];
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  return { left: Math.min(a, c), right: Math.max(a, c), bottom: Math.min(b, d), top: Math.max(b, d) };
}

function numbers(value: PDFObject | undefined, count: number): number[] | null {
  if (!(value instanceof PDFArray) || value.size() !== count) return null;
  const all = Array.from({ length: count }, (_, i) => value.lookup(i));
  return all.every((one) => one instanceof PDFNumber) ? all.map((one) => (one as PDFNumber).asNumber()) : null;
}

/** What a reader draws for it: of a check box, whether it's ticked. */
function lookOf(annotation: PDFDict): { ref: PDFObject; stream: PDFStream } | null {
  const all = annotation.lookup(name("AP"));
  if (!(all instanceof PDFDict)) return null;
  let ref = all.get(name("N"));
  const looks = all.lookup(name("N"));
  if (looks instanceof PDFDict && !(looks instanceof PDFStream)) {
    const state = annotation.lookup(name("AS"));
    ref = state instanceof PDFName ? looks.get(state) : undefined;
  }
  const stream = annotation.context.lookup(ref);
  return ref && stream instanceof PDFStream ? { ref, stream } : null;
}

/** Some programs leave drawing a filled in field to the reader. */
async function giveLook(pdf: PDFDocument, widget: PDFDict): Promise<void> {
  try {
    const field = pdf.getForm().getFields().find(({ acroField }) => acroField.dict === widget || acroField.getWidgets().some(({ dict }) => dict === widget));
    field?.defaultUpdateAppearances(await pdf.embedFont(StandardFonts.Helvetica));
  } catch {
    // Letters that this font doesn't have, for example. The field stays a field.
  }
}

/** Draws it where a reader would: its box, turned by its matrix, fills the place on the page. */
function draw({ node, doc: { context } }: PDFPage, { ref, stream }: { ref: PDFObject; stream: PDFStream }, { left, bottom, right, top }: Place): void {
  const box = placeOf(stream.dict.lookup(name("BBox")));
  if (!box) return;
  const [a, b, c, d, e, f] = (numbers(stream.dict.lookup(name("Matrix")), 6) ?? [1, 0, 0, 1, 0, 0]) as [number, number, number, number, number, number];
  const corners = [[box.left, box.bottom], [box.left, box.top], [box.right, box.bottom], [box.right, box.top]].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f] as const);
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const [fromX, fromY] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - fromX, Math.max(...ys) - fromY];
  if (!width || !height) return;
  const [scaleX, scaleY] = [(right - left) / width, (top - bottom) / height];
  stream.dict.set(name("Type"), name("XObject"));
  stream.dict.set(name("Subtype"), name("Form"));
  const key = node.newXObject("Field", ref instanceof PDFRef ? ref : context.register(stream));
  const place = [scaleX, 0, 0, scaleY, left - fromX * scaleX, bottom - fromY * scaleY].map((value) => +value.toFixed(5)).join(" ");
  node.addContentStream(context.register(context.stream(`q ${place} cm ${key} Do Q\n`)));
}
