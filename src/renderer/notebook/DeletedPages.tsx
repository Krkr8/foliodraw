import { useEffect, useState } from "react";
import type { DeletedPage, DocumentFile } from "../../shared/types";
import { Dialog } from "../Dialog";
import type { PdfPages } from "../pdf/pdfPages";
import { pagePreview } from "./exportNotebook";

interface Props {
  path: string;
  document: DocumentFile;
  pdfs: PdfPages;
  onBringBack(pageId: string): void;
  onClose(): void;
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The notebook's deleted pages, except empty ones. */
export function DeletedPages({ path, document, pdfs, onBringBack, onClose }: Props) {
  const [pages, setPages] = useState<(DeletedPage & { picture: string })[]>([]);
  const [state, setState] = useState<"loading" | "done" | "failed">("loading");

  useEffect(() => {
    let closed = false;
    const pictures: string[] = [];
    const load = async () => {
      for (const page of await window.folio.vault.deletedPages(path)) {
        if (closed) return;
        const png = await pagePreview(path, document, page.head, pdfs).catch(() => null);
        if (!png || closed) continue;
        const picture = URL.createObjectURL(new Blob([png], { type: "image/png" }));
        pictures.push(picture);
        setPages((pages) => [...pages, { ...page, picture }]);
      }
    };
    load().then(
      () => setState("done"),
      () => setState("failed"),
    );
    return () => {
      closed = true;
      pictures.forEach(URL.revokeObjectURL);
    };
  }, []);

  return (
    <Dialog label="Deleted pages" onClose={onClose} className="deleted-pages">
      <h2>Deleted pages</h2>
      <ul>
        {pages.map(({ head, time, picture }) => (
          <li key={head.id}>
            <img src={picture} alt={`Page deleted on ${dateTime.format(time)}`} />
            <span>{dateTime.format(time)}</span>
            <button onClick={() => onBringBack(head.id)}>Bring back</button>
          </li>
        ))}
      </ul>
      {state === "loading" && <p role="status">Looking for deleted pages…</p>}
      {state === "done" && !pages.length && <p>There are no deleted pages with something on them.</p>}
      {state === "failed" && <p role="alert">The notebook's folder can't be read right now.</p>}
      <div className="dialog-actions">
        <button onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}
