import type { PageHead, Stamped } from "./types";

/** The same answer on every device, whichever of the two it saw first. */
export const newest = <T>(a: Stamped<T>, b: Stamped<T>): Stamped<T> => (a.n !== b.n ? (a.n > b.n ? a : b) : a.d >= b.d ? a : b);

/** Takes the newest of each detail. Both are heads of the same page. */
export function mergeHeads(a: PageHead, b: PageHead): PageHead {
  const either = <T>(x?: Stamped<T>, y?: Stamped<T>) => (x && y ? newest(x, y) : (x ?? y));
  const size = either(a.size, b.size);
  const paper = either(a.paper, b.paper);
  return {
    ...a,
    position: newest(a.position, b.position),
    deleted: newest(a.deleted, b.deleted),
    ...(size && { size }),
    ...(paper && { paper }),
  };
}
