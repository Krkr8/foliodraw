import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { PrintPage } from "../../shared/bridge";
import { lighterStroke } from "../../shared/lighterStroke";
import { paperLines } from "../../shared/paperLines";
import { A4 } from "../../shared/strip";
import type { DocumentFile, PageHead, PageSize, PaperStyle, Side } from "../../shared/types";
import { cutOut, cutOutPicture, encode, excalidrawFile, toText, type ExportSource } from "../editor/exporting";
import { ImageStore } from "../editor/images";
import { read, sessionOf } from "../editor/sessions";
import { PAPER_COLORS } from "./drawPaper";

// How much is printed at once. A long notebook as a single document would fill the memory.
const MOST_PAGES = 20;
const MOST_LETTERS = 20_000_000;

interface Notebook {
  path: string;
  document: DocumentFile;
  pages: PageHead[];
  /** The id of the page in view. */
  page: string;
}

export function notebookSource({ path, document, pages, page }: Notebook): ExportSource {
  const name = path.split("/").at(-1)!.replace(/\.folio$/, "");
  const { side, paper } = document.notebook!;
  const inView = pages.findIndex(({ id }) => id === page) + 1;
  const sizeOf = (head: PageHead) => head.size?.v ?? A4;
  const drawPaper = (svg: SVGSVGElement, head: PageHead) => svg.querySelector("defs")!.after(paperOf(sizeOf(head), head.paper?.v ?? paper.v, side.v, svg.viewBox.baseVal));
  const toSvg = async (head: PageHead, withPaper: boolean) => {
    const { elements, files } = await contentOf(path, head.id);
    const svg = await cutOut(elements, files, sizeOf(head));
    if (withPaper) drawPaper(svg, head);
    return svg;
  };

  return {
    pages: { inView, count: pages.length },
    isEmpty: false,
    hasSelection: false,
    async make(format, { background, onlyPage }, onPage, signal) {
      const head = pages[inView - 1]!;
      const pageName = `${name}, page ${inView}.${format}`;
      if (format === "svg") return { name: pageName, bytes: encode(toText(await toSvg(head, background))) };
      if (format !== "pdf") {
        const { elements, files } = await contentOf(path, head.id);
        if (format === "excalidraw") return { name: pageName, bytes: excalidrawFile(elements, "#ffffff", files) };
        const behind = background ? await cutOut([], {}, sizeOf(head)) : null;
        if (behind) drawPaper(behind, head);
        return { name: pageName, bytes: await cutOutPicture(elements, files, sizeOf(head), behind) };
      }

      const parts: Uint8Array[] = [];
      const unread: number[] = [];
      let batch: PrintPage[] = [];
      let letters = 0;
      const print = async () => {
        if (batch.length) parts.push(await window.folio.pdf.print(batch));
        batch = [];
        letters = 0;
      };
      for (const [index, head] of onlyPage ? ([[inView - 1, pages[inView - 1]!]] as const) : pages.entries()) {
        signal.throwIfAborted();
        onPage(index + 1);
        const svg = await toSvg(head, background).catch(async () => {
          unread.push(index + 1);
          return cutOut([], {}, sizeOf(head));
        });
        const text = toText(ownNames(lighter(svg), `p${index}-`));
        if (batch.length === MOST_PAGES || letters + text.length > MOST_LETTERS) await print();
        batch.push({ svg: text, size: sizeOf(head) });
        letters += text.length;
      }
      signal.throwIfAborted();
      await print();
      signal.throwIfAborted();
      return { name: onlyPage ? pageName : `${name}.pdf`, bytes: await window.folio.pdf.finish(parts, name), unread };
    },
  };
}

/** What's on a page now, saved or not. */
async function contentOf(path: string, pageId: string): Promise<{ elements: ExcalidrawElement[]; files: BinaryFiles }> {
  const session = sessionOf(pageId);
  const page = session?.page ?? (await window.folio.vault.readPage(path, pageId)).page;
  const elements = read(page.elements.filter((element) => !element.isDeleted));
  const images = await (session?.images ?? new ImageStore()).load(path, elements);
  return { elements, files: Object.fromEntries(images.map((image) => [image.id, image])) };
}

/** The paper as shapes, so it's sharp at any size. */
function paperOf(size: PageSize, style: PaperStyle, side: Side, { x, y }: { x: number; y: number }): SVGGElement {
  const { across, down, margin } = paperLines(size, style, side);
  const { width, height } = size;
  const short = (value: number) => +value.toFixed(3);
  const add = (name: string, attributes: Record<string, string | number>) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, `${value}`);
    return element;
  };
  const group = add("g", { transform: `translate(${x} ${y})`, fill: "none" }) as SVGGElement;
  group.append(add("rect", { width, height, fill: PAPER_COLORS.page }));
  if (style === "dots") {
    // Ten corners look round at this size. Edge shows no lines without a length, which would be shorter.
    const corners = Array.from({ length: 10 }, (_, i) => [Math.cos((i * Math.PI) / 5), Math.sin((i * Math.PI) / 5)] as const);
    const dots = across.flatMap((y) => down.map((x) => `M${corners.map(([right, below]) => `${Math.round((x + right) * 100)},${Math.round((y + below) * 100)}`).join("L")}Z`));
    group.append(add("path", { d: dots.join(""), fill: PAPER_COLORS.dot, transform: "scale(0.01)" }));
  } else if (across.length) {
    const lines = [...across.map((y) => `M0 ${short(y)}H${width}`), ...down.map((x) => `M${short(x)} 0V${height}`)];
    group.append(add("path", { d: lines.join(""), stroke: PAPER_COLORS.line, "stroke-width": 0.8 }));
  }
  if (margin !== null) group.append(add("path", { d: `M${short(margin)} 0V${height}`, stroke: PAPER_COLORS.margin, "stroke-width": 1.8 }));
  return group;
}

/** Pen strokes take up most of a notebook's PDF. */
function lighter(svg: SVGSVGElement): SVGSVGElement {
  for (const path of svg.querySelectorAll("path")) {
    const d = lighterStroke(path.getAttribute("d") ?? "");
    if (!d) continue;
    path.setAttribute("d", d);
    path.setAttribute("transform", `${path.getAttribute("transform") ?? ""} scale(0.01)`);
  }
  return svg;
}

/**
 * Pages are printed together in one document, where names count for all of
 * them. Each has its own part of a font under the same name, and copied pages
 * use the same ids.
 */
function ownNames(svg: SVGSVGElement, prefix: string): SVGSVGElement {
  const families = new Set<string>();
  for (const style of svg.querySelectorAll("style")) {
    style.textContent = style.textContent!.replace(/(font-family:\s*)([^;]+?)(\s*;)/g, (_, before: string, family: string, after: string) => {
      const name = family.replace(/^["']|["']$/g, "");
      families.add(name);
      return `${before}"${prefix}${name}"${after}`;
    });
  }
  for (const element of svg.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      if (name === "id") element.setAttribute(name, prefix + value);
      else if (/(^|:)href$/.test(name) && value.startsWith("#")) element.setAttribute(name, `#${prefix}${value.slice(1)}`);
      else if (value.startsWith("url(#")) element.setAttribute(name, value.replace("url(#", `url(#${prefix}`));
      else if (name === "font-family") {
        const names = value.split(",").map((family) => family.trim().replace(/^["']|["']$/g, ""));
        element.setAttribute(name, names.map((family) => (families.has(family) ? `"${prefix}${family}"` : /^[\w-]+$/.test(family) ? family : `"${family}"`)).join(", "));
      }
    }
  }
  return svg;
}
