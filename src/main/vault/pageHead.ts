import { open, readFile } from "node:fs/promises";
import { checkHead, DamagedPage } from "../../shared/checkPage";
import type { PageHead } from "../../shared/types";

const FIRST_BYTES = 64 * 1024;
/** `JSON.stringify` writes a page's details before its shapes. */
const SHAPES = ',"elements":[';

function parse(text: string): PageHead {
  let page: { folio?: unknown } | null;
  try {
    page = JSON.parse(text);
  } catch {
    throw new DamagedPage("Not a complete file");
  }
  return checkHead(page?.folio);
}

/** The page's details if the text begins with them; null if another program wrote it in another order. */
function atStart(text: string): PageHead | null {
  const end = text.indexOf(SHAPES);
  if (end < 0) return null;
  try {
    return parse(`${text.slice(0, end)}}`);
  } catch {
    return null;
  }
}

/** Finds a page's details in its file's text, or throws `DamagedPage`. */
export const headIn = (text: string): PageHead => atStart(text) ?? parse(text);

/** Reads a page's details without its shapes, which can be a thousand times as large. */
export async function readHead(path: string): Promise<PageHead> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(FIRST_BYTES), 0, FIRST_BYTES, 0);
    return atStart(buffer.toString("utf8", 0, bytesRead)) ?? parse(await readFile(path, "utf8"));
  } finally {
    await file.close();
  }
}
