import type { PageFile } from "./types";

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

/** Reads a page file's text, or throws `DamagedPage`. */
export function parsePage(text: string): PageFile {
  let page: unknown;
  try {
    page = JSON.parse(text);
  } catch {
    throw new DamagedPage("Not a complete file");
  }
  if (!isObject(page) || !isObject(page.folio)) throw new DamagedPage("Not a FolioDraw page");
  const { id, docId, position, deleted } = page.folio;
  if (typeof id !== "string" || typeof docId !== "string" || !isObject(position) || typeof position.v !== "string" || !isObject(deleted) || typeof deleted.v !== "boolean")
    throw new DamagedPage("Its details are missing");
  if (!Array.isArray(page.elements) || !page.elements.every(isShape)) throw new DamagedPage("Its shapes can't be read");
  const background = isObject(page.appState) ? page.appState.viewBackgroundColor : undefined;
  return { ...(page as unknown as PageFile), appState: { viewBackgroundColor: typeof background === "string" ? background : "#ffffff" } };
}
