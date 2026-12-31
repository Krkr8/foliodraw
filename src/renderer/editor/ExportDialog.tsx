import { useEffect, useRef, useState } from "react";
import { Dialog } from "../Dialog";
import { UnusablePdf } from "../pdf/pdfFile";
import type { ExportFormat, ExportSource } from "./exporting";

const FORMATS: Record<ExportFormat, [label: string, detail: string]> = {
  pdf: ["PDF", "For printing, sending and handing in"],
  png: ["PNG image", "For chats, documents and websites"],
  svg: ["SVG image", "Stays sharp at any size"],
  excalidraw: ["Excalidraw file", "Can be edited again in Excalidraw"],
};

const list = new Intl.ListFormat("en");
const pagesIn = (numbers: number[]) => `${numbers.length === 1 ? "page" : "pages"} ${list.format(numbers.map(String))}`;

export function ExportDialog({ source, onClose }: { source: ExportSource; onClose(): void }) {
  const { pages, isEmpty, hasSelection } = source;
  const order: ExportFormat[] = pages ? ["pdf", "png", "svg", "excalidraw"] : ["png", "svg", "pdf", "excalidraw"];
  const [format, setFormat] = useState(order[0]!);
  const [background, setBackground] = useState(true);
  const [onlySelected, setOnlySelected] = useState(false);
  const [onlyPage, setOnlyPage] = useState(false);
  const [state, setState] = useState<"ready" | "saving">("ready");
  const [problem, setProblem] = useState("");
  const [page, setPage] = useState(0);
  const [notes, setNotes] = useState<string[]>([]);
  const [isComplete, setIsComplete] = useState(true);
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);

  const save = async () => {
    const { signal } = (stop.current = new AbortController());
    setState("saving");
    setPage(0);
    setProblem("This couldn't be exported.");
    try {
      const { name, content, unread = [], unwritten = [], beside = [], asPictures = false } = await source.make(format, { background, onlySelected, onlyPage }, setPage, signal);
      if (signal.aborted) {
        if (!(content instanceof Uint8Array)) await window.folio.pdf.discard(content);
        return;
      }
      setProblem("This couldn't be saved. Try another folder.");
      if (await window.folio.saveAs(name, content)) {
        const notes: string[] = [];
        if (unread.length) notes.push(unread.length === 1 ? `Page ${unread[0]} can't be read, so it's empty in the PDF.` : `P${pagesIn(unread).slice(1)} can't be read, so they're empty in the PDF.`);
        if (unwritten.length) notes.push(`What's written on ${pagesIn(unwritten)} can't be read, so it isn't in the PDF.`);
        if (asPictures) notes.push("The original PDF is damaged or unusual, so its pages are in the new one as pictures. Text in them can't be selected.");
        if (beside.length) notes.push(`There's something beside the paper of ${pagesIn(beside)}. It isn't in the PDF.`);
        setIsComplete(!unread.length && !unwritten.length && !beside.length);
        if (notes.length) setNotes(notes);
        else onClose();
      } else setProblem("");
    } catch (error) {
      if (error instanceof UnusablePdf) setProblem("The PDF behind these pages can't be read. Is it still in the document's assets folder? If another program syncs the folder, wait until it's done.");
      // Otherwise the problem is already set.
    }
    setState("ready");
  };

  if (notes.length) {
    return (
      <Dialog label="Export" onClose={onClose}>
        <h2>{isComplete ? "Saved" : "Saved, but not complete"}</h2>
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        <div className="dialog-actions">
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog label="Export" onClose={onClose} className="settings">
      <h2>Export</h2>
      <fieldset className="choices" disabled={state === "saving"}>
        <legend className="visually-hidden">Format</legend>
        {order.map((value) => {
          const [label, detail] = FORMATS[value];
          return (
            <label className="setting" key={value}>
              <input type="radio" name="format" aria-label={label} checked={format === value} onChange={() => setFormat(value)} />
              <span>
                {label}
                <small>{pages && value !== "pdf" ? `${detail}. Only page ${pages.inView}.` : detail}</small>
              </span>
            </label>
          );
        })}
      </fieldset>
      <fieldset className="choices" disabled={state === "saving"}>
        <legend className="visually-hidden">Content</legend>
        {format !== "excalidraw" && (
          <label className="setting">
            <input type="checkbox" checked={background} onChange={(event) => setBackground(event.target.checked)} />
            <span>{pages?.fromPdf ? "Paper of pages you added" : pages ? "Paper" : "Background"}</span>
          </label>
        )}
        {pages && pages.count > 1 && format === "pdf" && (
          <label className="setting">
            <input type="checkbox" checked={onlyPage} onChange={(event) => setOnlyPage(event.target.checked)} />
            <span>Only page {pages.inView}</span>
          </label>
        )}
        {hasSelection && (
          <label className="setting">
            <input type="checkbox" checked={onlySelected} onChange={(event) => setOnlySelected(event.target.checked)} />
            <span>Only what's selected</span>
          </label>
        )}
      </fieldset>
      {isEmpty && <p>There's nothing to export yet. Draw something first.</p>}
      {state === "ready" && problem && <p role="alert">{problem}</p>}
      <div className="dialog-actions">
        {state === "saving" && <p role="status">{pages && page > 0 && format === "pdf" && !onlyPage ? `Page ${page} of ${pages.count}` : "Working…"}</p>}
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={isEmpty || state === "saving"} onClick={() => void save()}>
          Save
        </button>
      </div>
    </Dialog>
  );
}
