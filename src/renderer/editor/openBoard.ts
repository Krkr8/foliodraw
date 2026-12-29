/** Lets the rest of the app save the open whiteboard before it moves or closes. */
let flush: (() => Promise<void>) | null = null;

export function setOpenBoard(save: () => Promise<void>): () => void {
  flush = save;
  return () => {
    if (flush === save) flush = null;
  };
}

export const saveOpenBoard = async () => flush?.();
