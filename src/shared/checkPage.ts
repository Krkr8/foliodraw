import type { PageMarks } from "./marks";
import type { PageFile, PageHead } from "./types";

/** The file is there, but what it holds can't be used. */
export class DamagedPage extends Error {
  override name = "DamagedPage";
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPoint = (value: unknown) => Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

/** What Excalidraw can't do without; it fills in the rest itself. */
function isShape(value: unknown): boolean {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.type !== "string") return false;
  for (const number of [value.x, value.y, value.width, value.height, value.angle, value.version]) if (number !== undefined && !Number.isFinite(number)) return false;
  if (["freedraw", "line", "arrow"].includes(value.type)) return Array.isArray(value.points) && value.points.every(isPoint);
  if (value.type === "text") return typeof value.text === "string";
  return true;
}

const isStamped = (value: unknown, isRight: (v: unknown) => boolean) => isObject(value) && isRight(value.v);
const isLength = (value: unknown) => Number.isFinite(value) && (value as number) > 0;

const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
/** By device number. */
const isCounts = (value: unknown) => isObject(value) && Object.entries(value).every(([device, count]) => /^\d+$/.test(device) && isCount(count));
const isStamp = (value: unknown) => Array.isArray(value) && value.length === 2 && value.every(isCount);

function isShapeMarks(value: unknown): boolean {
  if (!isObject(value) || !isStamp(value.b)) return false;
  const { c, v, x, g } = value;
  const knows = g === undefined || g === 1 || (isObject(g) && isCount(g.b) && (g.x === undefined || isCounts(g.x)));
  return knows && (c === undefined || (isObject(c) && Object.values(c).every(isStamp))) && (v === undefined || isCount(v)) && (x === undefined || isCounts(x));
}

/** Without its notes, a page can still be used. */
function checkMarks(marks: unknown): PageMarks | undefined {
  if (!isObject(marks)) return;
  const { background, shapes } = marks;
  const isRight = (background === undefined || isStamp(background)) && (shapes === undefined || (isObject(shapes) && Object.values(shapes).every(isShapeMarks)));
  return isRight ? (marks as PageMarks) : undefined;
}

/** Checks a page's `folio` block, or throws `DamagedPage`. */
export function checkHead(folio: unknown): PageHead {
  if (!isObject(folio)) throw new DamagedPage("Not a FolioDraw page");
  const { id, docId, position, deleted, size, paper, pdf, edits, seen } = folio;
  const complete =
    typeof id === "string" &&
    typeof docId === "string" &&
    isStamped(position, (v) => typeof v === "string") &&
    isStamped(deleted, (v) => typeof v === "boolean") &&
    (size === undefined || isStamped(size, (v) => isObject(v) && isLength(v.width) && isLength(v.height))) &&
    (paper === undefined || isStamped(paper, (v) => [null, "blank", "grid", "lines", "dots"].includes(v as null))) &&
    (edits === undefined || isCounts(edits)) &&
    (seen === undefined || isCounts(seen)) &&
    (pdf === undefined || (isObject(pdf) && typeof pdf.file === "string" && /^[\w-]{1,128}$/.test(pdf.file) && Number.isInteger(pdf.page) && (pdf.page as number) > 0));
  if (!complete) throw new DamagedPage("Its details are missing");
  return folio as unknown as PageHead;
}

/** Reads a page file's text, or throws `DamagedPage`. */
export function parsePage(text: string): PageFile {
  let page: unknown;
  try {
    page = JSON.parse(text);
  } catch {
    throw new DamagedPage("Not a complete file");
  }
  if (!isObject(page)) throw new DamagedPage("Not a FolioDraw page");
  checkHead(page.folio);
  if (!Array.isArray(page.elements) || !page.elements.every(isShape)) throw new DamagedPage("Its shapes can't be read");
  const background = isObject(page.appState) ? page.appState.viewBackgroundColor : undefined;
  const { marks, ...rest } = page;
  const known = checkMarks(marks);
  return { ...(rest as unknown as PageFile), ...(known && { marks: known }), appState: { viewBackgroundColor: typeof background === "string" ? background : "#ffffff" } };
}
