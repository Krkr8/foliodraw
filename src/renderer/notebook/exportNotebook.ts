import { getCommonBounds } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { FinalPdfPage, PrintPage } from "../../shared/bridge";
import { lighterStroke } from "../../shared/lighterStroke";
import { paperLines } from "../../shared/paperLines";
import { A4, layout, shift, type Slot } from "../../shared/strip";
import type { DocumentFile, PageHead, PageSize, PaperStyle, Side } from "../../shared/types";
import { withIds } from "../../shared/withIds";
import { cutOut, cutOutPicture, encode, excalidrawFile, pictureScale, toText, type Exported, type ExportSource } from "../editor/exporting";
import { ImageStore } from "../editor/images";
import { read, sessionOf } from "../editor/sessions";
import type { PdfPages } from "../pdf/pdfPages";
import { PAPER_COLORS } from "./drawPaper";

// How much is printed at once. A long notebook as a single document would fill the memory.
const MOST_PAGES = 20;
/** Shapes are looked for on this many pages above and below. */
const REACH = 2;
const MOST_LETTERS = 20_000_000;

interface Notebook {
  path: string;
  document: DocumentFile;
  pages: PageHead[];
  /** The id of the page in view. */
  page: string;
  pdfs: PdfPages;
}

export function notebookSource({ path, document, pages, page, pdfs }: Notebook): ExportSource {
  const name = path.split("/").at(-1)!.replace(/\.folio$/, "");
  const inView = pages.findIndex(({ id }) => id === page) + 1;
  const sizeOf = (head: PageHead) => head.size?.v ?? A4;
  const drawBehind = async (svg: SVGSVGElement, head: PageHead, isPhoto = false) =>
    svg.querySelector("defs")!.after(await behind(head, document, svg.viewBox.baseVal, pdfs, pictureScale(sizeOf(head)), isPhoto));
  const slots = layout(pages);
  /** Pages next to each other need each other's shapes. */
  const contents = new Map<number, Promise<Content>>();
  const contentAt = (index: number) => {
    for (const other of contents.keys()) if (Math.abs(other - index) > 2 * REACH) contents.delete(other);
    if (!contents.has(index)) contents.set(index, contentOf(path, pages[index]!.id));
    return contents.get(index)!;
  };
  /** Everything that shows on a page, as it does in the notebook: also what reaches over from the pages above and below. */
  const shownOn = async (index: number): Promise<Content & { isBeside: boolean }> => {
    const own = await contentAt(index);
    let { files } = own;
    const elements: ExcalidrawElement[] = [];
    for (let at = Math.max(0, index - REACH); at <= Math.min(pages.length - 1, index + REACH); at++) {
      if (at === index) {
        elements.push(...own.elements);
        continue;
      }
      const other = await contentAt(at).catch(() => null);
      if (!other) continue;
      const placed = shift(shift(other.elements, slots[at]!, "strip"), slots[index]!, "page");
      const reaching = reachingInto(placed, slots[index]!);
      if (!reaching.length) continue;
      elements.push(...withIds(reaching, new Map(reaching.map(({ id }) => [id, `${at}-${id}`]))));
      files = { ...other.files, ...files };
    }
    const near = slots.slice(Math.max(0, index - REACH), index + REACH + 1);
    const seen = new Set(near.flatMap((slot) => reachingInto(shift(own.elements, slots[index]!, "strip"), { ...slot, inStrip: true }).map(({ id }) => id)));
    return { elements, files, isBeside: own.elements.some(({ id }) => !seen.has(id)) };
  };
  const toSvg = async (index: number, { elements, files }: Content, withPaper: boolean, isPhoto = false) => {
    const svg = await cutOut(elements, files, sizeOf(pages[index]!));
    if (withPaper) await drawBehind(svg, pages[index]!, isPhoto);
    return svg;
  };

  /** With `asPictures`, the pages of the original PDFs are printed too, as pictures. */
  const makePdf = async (indexes: number[], withPaper: boolean, asPictures: boolean, onPage: (number: number) => void, signal: AbortSignal): Promise<Omit<Exported, "name">> => {
    const parts: Uint8Array[] = [];
    const final: FinalPdfPage[] = [];
    const [unread, unwritten, beside]: number[][] = [[], [], []];
    let batch: PrintPage[] = [];
    let letters = 0;
    const print = async () => {
      if (batch.length) parts.push(await window.folio.pdf.print(batch));
      batch = [];
      letters = 0;
    };
    for (const index of indexes) {
      signal.throwIfAborted();
      onPage(index + 1);
      const head = pages[index]!;
      const pdf = asPictures ? undefined : head.pdf;
      let hasPaper = withPaper || !!head.pdf;
      const shown = await shownOn(index).catch(() => {
        (head.pdf ? unwritten : unread)!.push(index + 1);
        hasPaper = !!head.pdf;
        return { elements: [], files: {}, isBeside: false };
      });
      if (shown.isBeside) beside!.push(index + 1);
      final.push({ ...(pdf && { pdf: { ...pdf, of: await pdfs.count(pdf.file) } }), printed: !pdf || shown.elements.length > 0, ...(pdf && { ink: inkOf(shown.elements) }) });
      if (!final.at(-1)!.printed) continue;
      const svg = await toSvg(index, shown, !pdf && hasPaper, true);
      const text = toText(ownNames(lighter(svg), `p${index}-`));
      if (batch.length === MOST_PAGES || letters + text.length > MOST_LETTERS) await print();
      batch.push({ svg: text, size: sizeOf(head) });
      letters += text.length;
    }
    signal.throwIfAborted();
    await print();
    signal.throwIfAborted();
    const content = await window.folio.pdf.finish(parts, name, final.some(({ pdf }) => pdf) ? { docPath: path, pages: final } : undefined).catch((error) => {
      if (asPictures || !final.some(({ pdf }) => pdf)) throw error;
      return null;
    });
    // pdf.js can show files that are too damaged to be taken apart.
    if (!content) return makePdf(indexes, withPaper, true, onPage, signal);
    return { content, unread, unwritten, beside, asPictures };
  };

  return {
    pages: { inView, count: pages.length, fromPdf: document.kind === "pdf" },
    isEmpty: false,
    hasSelection: false,
    async make(format, { background, onlyPage }, onPage, signal) {
      const head = pages[inView - 1]!;
      const pageName = `${name}, page ${inView}.${format}`;
      const withPaper = background || !!head.pdf; // a PDF's page isn't paper that could be left out
      if (format === "svg") return { name: pageName, content: encode(toText(await toSvg(inView - 1, await shownOn(inView - 1), withPaper))) };
      if (format === "excalidraw") {
        const { elements, files } = await contentAt(inView - 1);
        return { name: pageName, content: excalidrawFile(elements, "#ffffff", files) };
      }
      if (format === "png") {
        const { elements, files } = await shownOn(inView - 1);
        const paper = withPaper ? await cutOut([], {}, sizeOf(head)) : null;
        if (paper) await drawBehind(paper, head);
        return { name: pageName, content: await cutOutPicture(elements, files, sizeOf(head), paper) };
      }
      const indexes = onlyPage ? [inView - 1] : [...pages.keys()];
      return { name: onlyPage ? pageName : `${name}.pdf`, ...(await makePdf(indexes, background, false, onPage, signal)) };
    },
  };
}

/** Where something is written, in points: 72 of them are 96 units. */
const inkOf = (elements: readonly ExcalidrawElement[]) => elements.map((element) => getCommonBounds([element]).map((value) => +(value * 0.75).toFixed(1)) as [number, number, number, number]);

/** The shapes that are at least partly on a page, with the frames that cut them off. */
function reachingInto(elements: readonly ExcalidrawElement[], { x, y, width, height, inStrip = false }: Slot & { inStrip?: boolean }): ExcalidrawElement[] {
  const [left, top] = inStrip ? [x, y] : [0, 0];
  const inside = elements.filter((element) => {
    const [x1, y1, x2, y2] = getCommonBounds([element]);
    return x2 > left && x1 < left + width && y2 > top && y1 < top + height;
  });
  const frames = new Set(inside.map(({ frameId }) => frameId));
  return elements.filter((element) => frames.has(element.id) || inside.includes(element));
}

/** A small picture of a page that isn't open, or null if it's empty. */
export async function pagePreview(path: string, document: DocumentFile, head: PageHead, pdfs: PdfPages): Promise<Uint8Array<ArrayBuffer> | null> {
  const { elements, files } = await contentOf(path, head.id);
  if (!elements.length && !head.pdf) return null;
  const size = head.size?.v ?? A4;
  const scale = 400 / size.width;
  const paper = await cutOut([], {}, size);
  paper.querySelector("defs")!.after(await behind(head, document, paper.viewBox.baseVal, pdfs, scale));
  return cutOutPicture(elements, files, size, paper, scale);
}

/** What's below the writing: the page of the PDF as a picture, `scale` pixels to a unit, or the paper. `isPhoto` makes a smaller file. */
async function behind(head: PageHead, { notebook }: DocumentFile, corner: { x: number; y: number }, pdfs: PdfPages, scale: number, isPhoto = false): Promise<SVGElement> {
  const size = head.size?.v ?? A4;
  if (!head.pdf) return paperOf(size, head.paper?.v ?? notebook!.paper.v, notebook!.side.v, corner);
  const [width, height] = [Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale))];
  const drawn = await pdfs.draw(head.pdf, { scale, x: 0, y: 0, width, height }, new AbortController().signal);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [width, height];
  canvas.getContext("2d")!.drawImage(drawn, 0, 0);
  drawn.close();
  const image = document.createElementNS("http://www.w3.org/2000/svg", "image");
  for (const [name, value] of Object.entries({ x: corner.x, y: corner.y, ...size, preserveAspectRatio: "none", href: isPhoto ? canvas.toDataURL("image/jpeg", 0.92) : canvas.toDataURL("image/png") })) image.setAttribute(name, `${value}`);
  return image;
}

interface Content {
  elements: ExcalidrawElement[];
  files: BinaryFiles;
}

/** What's on a page now, saved or not. */
async function contentOf(path: string, pageId: string): Promise<Content> {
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
