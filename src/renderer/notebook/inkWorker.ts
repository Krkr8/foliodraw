import type { PageFile } from "../../shared/types";
import { inOrder } from "../../shared/orderKeys";
import type { Region } from "../pdf/pageImages";
import { drawInk } from "./drawInk";

export interface InkJob {
  number: number;
  /** A page's file, or nothing for an empty page. */
  text: string;
  region: Region;
}
export interface InkDone {
  number: number;
  image?: ImageBitmap;
  /** How many shapes the page has. */
  count: number;
}

const answer = (done: InkDone, transfer: Transferable[] = []) => (postMessage as (message: InkDone, transfer: Transferable[]) => void)(done, transfer);

addEventListener("message", ({ data: { number, text, region } }: MessageEvent<InkJob>) => {
  try {
    const elements = text ? inOrder((JSON.parse(text) as PageFile).elements).filter(({ isDeleted }) => !isDeleted) : [];
    const canvas = new OffscreenCanvas(region.width, region.height);
    const context = canvas.getContext("2d")!;
    context.setTransform(region.scale, 0, 0, region.scale, -region.x, -region.y);
    drawInk(context, elements);
    const image = canvas.transferToImageBitmap();
    answer({ number, image, count: elements.length }, [image]);
  } catch {
    answer({ number, count: 0 });
  }
});
