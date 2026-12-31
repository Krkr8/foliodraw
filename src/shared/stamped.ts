import { covers, joinCounts } from "./marks";
import type { PageHead, Stamped } from "./types";

/** The same answer on every device, whichever of the two it saw first. */
export const newest = <T>(a: Stamped<T>, b: Stamped<T>): Stamped<T> => (a.n !== b.n ? (a.n > b.n ? a : b) : a.d >= b.d ? a : b);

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
