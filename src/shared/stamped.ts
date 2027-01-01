import { covers, joinCounts } from "./marks";
import type { DocumentFile, PageHead, Stamped } from "./types";

/** The same answer on every device, whichever of the two it saw first. */
export function newest<T>(a: Stamped<T>, b: Stamped<T>): Stamped<T> {
  if (a.n !== b.n) return a.n > b.n ? a : b;
  if (a.d !== b.d) return a.d > b.d ? a : b;
  // Two devices can each work out something that's nobody's change, and know different things while they do.
  return JSON.stringify(a.v) <= JSON.stringify(b.v) ? a : b;
}

type Notebook = NonNullable<DocumentFile["notebook"]>;
export const mergeNotebook = (a: Notebook, b: Notebook): Notebook => ({ side: newest(a.side, b.side), paper: newest(a.paper, b.paper), size: newest(a.size, b.size) });

/**
 * Takes the newest of each detail. Both are heads of the same page. If one side
 * deleted it without having seen what the other wrote, it stays.
 */
export function mergeHeads(a: PageHead, b: PageHead): PageHead {
  const either = <T>(x?: Stamped<T>, y?: Stamped<T>) => (x && y ? newest(x, y) : (x ?? y));
  const size = either(a.size, b.size);
  const paper = either(a.paper, b.paper);
  const edits = (a.edits || b.edits) && joinCounts(a.edits, b.edits);
  const seen = (a.seen || b.seen) && joinCounts(a.seen, b.seen);
  const deleted = newest(a.deleted, b.deleted);
  // Every device comes to this by itself, so it's nobody's change.
  const isMissed = deleted.v && !covers(seen ?? {}, edits ?? {});
  return {
    ...a,
    position: newest(a.position, b.position),
    deleted: isMissed ? { v: false, n: deleted.n + 1, d: "" } : deleted,
    ...(size && { size }),
    ...(paper && { paper }),
    ...(edits && { edits }),
    ...(seen && { seen }),
  };
}
