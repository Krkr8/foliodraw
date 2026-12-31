import { exportToBlob, exportToCanvas, exportToSvg, restoreElements, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { FinishedPdf } from "../../shared/bridge";
import type { PageSize } from "../../shared/types";
import { arabicFontRules } from "./arabicFont";
import { withFullEnds } from "./strokeEnds";

export type ExportFormat = "pdf" | "png" | "svg" | "excalidraw";

export interface ExportOptions {
  /** The background, or a notebook's paper. */
  background: boolean;
  onlySelected: boolean;
  /** Only the page in view. */
  onlyPage: boolean;
}

export interface Exported {
  /** For the file. */
  name: string;
  content: Uint8Array | FinishedPdf;
  /** Numbers of pages that couldn't be read and are empty. */
  unread?: number[];
  /** Numbers of pages of a PDF without what was written on them, because that couldn't be read. */
  unwritten?: number[];
  /** The original PDF's pages had to become pictures. */
  asPictures?: boolean;
  /** Numbers of pages that have something beside their paper, where the export doesn't reach. */
  beside?: number[];
}

/** What the export window offers for a document. */
export interface ExportSource {
  /** For a notebook, whose pictures and Excalidraw files hold the page in view. */
  pages?: { inView: number; count: number; fromPdf: boolean };
  isEmpty: boolean;
  hasSelection: boolean;
  make(format: ExportFormat, options: ExportOptions, onPage: (number: number) => void, signal: AbortSignal): Promise<Exported>;
}

const PADDING = 16;
const SCALE = 2;
// Chromium can't draw larger pictures.
const MAX_SIDE = 16_384;
const MAX_PIXELS = 268_000_000;
/** 200 inches, the largest page a PDF can have. */
const MAX_PAGE = 200 * 96;

/** How many pixels of a picture stand for one of the drawing. */
export const pictureScale = ({ width, height }: PageSize) => Math.min(SCALE, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));

export const toText = (svg: SVGSVGElement) => new XMLSerializer().serializeToString(svg);
export const encode = (text: string) => new TextEncoder().encode(text);
const toBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** A file Excalidraw can open. */
export const excalidrawFile = (elements: readonly ExcalidrawElement[], viewBackgroundColor: string, files: BinaryFiles) =>
  encode(serializeAsJSON(elements, { viewBackgroundColor }, files, "local"));

/** The shapes to export: the selected ones with the texts and frame contents that belong to them, or all. */
function shapesToExport(api: ExcalidrawImperativeAPI, onlySelected: boolean): readonly NonDeleted<ExcalidrawElement>[] {
  const elements = withFullEnds(api.getSceneElements());
  if (!onlySelected) return elements;
  const { selectedElementIds } = api.getAppState();
  const selected = (id: string | null | undefined) => !!id && !!selectedElementIds[id];
  return elements.filter((element) => selected(element.id) || selected(element.frameId) || (element.type === "text" && selected(element.containerId)));
}

export const whiteboardSource = (api: ExcalidrawImperativeAPI, name: string): ExportSource => ({
  isEmpty: shapesToExport(api, false).length === 0,
  hasSelection: shapesToExport(api, true).length > 0,
  make: async (format, options) => ({ name: `${name}.${format}`, content: await makeWhiteboard(api, name, format, options) }),
});

const SVG = "http://www.w3.org/2000/svg";
/** Two mistakes in Excalidraw's SVGs. */
function repaired(svg: SVGSVGElement): SVGSVGElement {
  // Right-aligned text that runs from right to left would begin where it should end.
  for (const text of svg.querySelectorAll('text[direction="rtl"][text-anchor="end"]')) if (Number(text.getAttribute("x"))) text.setAttribute("text-anchor", "start");
  // With a namespace it has no effect, so frames wouldn't cut off what's in them.
  for (const element of svg.querySelectorAll("*")) {
    const clip = element.getAttributeNS(SVG, "clip-path");
    if (!clip) continue;
    element.removeAttributeNS(SVG, "clip-path");
    element.setAttribute("clip-path", clip);
  }
  return svg;
}

async function makeWhiteboard(api: ExcalidrawImperativeAPI, name: string, format: ExportFormat, { background, onlySelected }: ExportOptions): Promise<Uint8Array | FinishedPdf> {
  const elements = shapesToExport(api, onlySelected);
  const files = api.getFiles();
  const appState = { ...api.getAppState(), exportBackground: background, exportWithDarkMode: false, exportEmbedScene: false };
  if (format === "excalidraw") return excalidrawFile(elements, appState.viewBackgroundColor, files);
  if (format === "png") {
    const blob = await exportToBlob({
      elements,
      appState,
      files,
      exportPadding: PADDING,
      mimeType: "image/png",
      getDimensions(width: number, height: number) {
        const scale = pictureScale({ width, height });
        return { width: Math.floor(width * scale), height: Math.floor(height * scale), scale };
      },
    });
    return toBytes(blob);
  }
  const svg = repaired(await exportToSvg({ elements, appState, files, exportPadding: PADDING }));
  svg.querySelector("style.style-fonts")?.append(await arabicFontRules(elements));
  if (format === "svg") return encode(toText(svg));
  const { width, height } = svg.viewBox.baseVal;
  const scale = Math.min(1, MAX_PAGE / Math.max(width, height));
  const { pdf } = window.folio;
  return pdf.finish([await pdf.print([{ svg: toText(svg), size: { width: Math.ceil(width * scale), height: Math.ceil(height * scale) } }])], name);
}

/**
 * Excalidraw moves an export's content to its corner. This shape is at 0, 0,
 * and drawn first, so it tells how far.
 */
const withCorner = (elements: readonly ExcalidrawElement[]) => {
  const corner = { type: "rectangle", id: "corner", x: 0, y: 0, width: 1, height: 1, strokeColor: "transparent", roughness: 0 } as unknown as ExcalidrawElement;
  return [...restoreElements([corner], null), ...elements] as NonDeleted<ExcalidrawElement>[];
};
/** Excalidraw measures the middle of lines, so thick ones need room. */
const LINE_ROOM = 64;
const NO_BACKGROUND = { exportBackground: false, exportWithDarkMode: false };

/** A part of a drawing: `size` large, with its upper left corner at 0, 0. Nothing is drawn behind the shapes. */
export async function cutOut(elements: readonly ExcalidrawElement[], files: BinaryFiles, size: PageSize, withFonts = true): Promise<SVGSVGElement> {
  const svg = repaired(await exportToSvg({ elements: withCorner(elements), appState: NO_BACKGROUND, files, exportPadding: LINE_ROOM, skipInliningFonts: withFonts ? undefined : true }));
  const corner = svg.querySelector(":scope > g")!;
  const [x, y] = /translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)/.exec(corner.getAttribute("transform")!)!.slice(1).map(Number);
  corner.remove();
  svg.setAttribute("viewBox", `${x} ${y} ${size.width} ${size.height}`);
  svg.setAttribute("width", `${size.width}`);
  svg.setAttribute("height", `${size.height}`);
  if (withFonts) svg.querySelector("style.style-fonts")?.append(await arabicFontRules(elements));
  return svg;
}

/**
 * The same part as a PNG, with `behind` below the shapes. Excalidraw draws
 * them, because an SVG used as a picture can appear before its fonts do.
 */
export async function cutOutPicture(elements: readonly ExcalidrawElement[], files: BinaryFiles, size: PageSize, behind: SVGSVGElement | null, scale = pictureScale(size)): Promise<Uint8Array<ArrayBuffer>> {
  const { x, y } = (await cutOut(elements, files, size, false)).viewBox.baseVal;
  const picture = document.createElement("canvas");
  picture.width = Math.floor(size.width * scale);
  picture.height = Math.floor(size.height * scale);
  const context = picture.getContext("2d")!;
  if (behind) {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(toText(behind))}`;
    await image.decode();
    context.drawImage(image, 0, 0, picture.width, picture.height);
  }
  let drawn = { width: 0, height: 0 };
  const shapes = await exportToCanvas({
    elements: withCorner(elements),
    appState: NO_BACKGROUND,
    files,
    exportPadding: LINE_ROOM,
    getDimensions(width: number, height: number) {
      const own = Math.min(scale, pictureScale({ width, height })); // smaller only if shapes reach far over the edge
      drawn = { width: Math.ceil(width * own) * (scale / own), height: Math.ceil(height * own) * (scale / own) };
      return { width: Math.ceil(width * own), height: Math.ceil(height * own), scale: own };
    },
  });
  // Whole pixels, or everything would get blurry.
  context.drawImage(shapes, Math.round(-x * scale), Math.round(-y * scale), drawn.width, drawn.height);
  const blob = await new Promise<Blob | null>((done) => picture.toBlob(done, "image/png"));
  if (!blob) throw new Error("The picture couldn't be made");
  return toBytes(blob);
}
