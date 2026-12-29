import { exportToBlob, exportToSvg, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeleted } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { arabicFontRules } from "./arabicFont";

export type ExportFormat = "png" | "svg" | "excalidraw";

export interface ExportOptions {
  background: boolean;
  onlySelected: boolean;
}

const PADDING = 16;
const SCALE = 2;
// Chromium can't draw larger pictures.
const MAX_SIDE = 16_384;
const MAX_PIXELS = 268_000_000;

/** The shapes to export: the selected ones with the texts and frame contents that belong to them, or all. */
export function shapesToExport(api: ExcalidrawImperativeAPI, onlySelected: boolean): readonly NonDeleted<ExcalidrawElement>[] {
  const elements = api.getSceneElements();
  if (!onlySelected) return elements;
  const { selectedElementIds } = api.getAppState();
  const selected = (id: string | null | undefined) => !!id && !!selectedElementIds[id];
  return elements.filter((element) => selected(element.id) || selected(element.frameId) || (element.type === "text" && selected(element.containerId)));
}

export async function exportWhiteboard(api: ExcalidrawImperativeAPI, format: ExportFormat, { background, onlySelected }: ExportOptions): Promise<Blob> {
  const elements = shapesToExport(api, onlySelected);
  const files = api.getFiles();
  const appState = { ...api.getAppState(), exportBackground: background, exportWithDarkMode: false, exportEmbedScene: false };
  if (format === "excalidraw") return new Blob([serializeAsJSON(elements, appState, files, "local")], { type: "application/json" });
  if (format === "svg") {
    const svg = await exportToSvg({ elements, appState, files, exportPadding: PADDING });
    svg.querySelector("style.style-fonts")?.append(await arabicFontRules(elements));
    return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
  }
  return exportToBlob({
    elements,
    appState,
    files,
    exportPadding: PADDING,
    mimeType: "image/png",
    getDimensions(width: number, height: number) {
      const scale = Math.min(SCALE, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
      return { width: Math.floor(width * scale), height: Math.floor(height * scale), scale };
    },
  });
}
