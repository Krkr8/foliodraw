import { useEffect, useRef, useState } from "react";
import { Dialog } from "../Dialog";
import type { ExportFormat, ExportSource } from "./exporting";

const FORMATS: Record<ExportFormat, [label: string, detail: string]> = {
  pdf: ["PDF", "For printing, sending and handing in"],
  png: ["PNG image", "For chats, documents and websites"],
  svg: ["SVG image", "Stays sharp at any size"],
  excalidraw: ["Excalidraw file", "Can be edited again in Excalidraw"],
};

const list = new Intl.ListFormat("en");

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
  const [unread, setUnread] = useState<number[]>([]);
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);

  const save = async () => {
    const { signal } = (stop.current = new AbortController());
    setState("saving");
    setPage(0);
    setProblem("This couldn't be exported.");
    try {
      const { name, bytes, unread = [] } = await source.make(format, { background, onlySelected, onlyPage }, setPage, signal);
      if (signal.aborted) return;
      setProblem("This couldn't be saved. Try another folder.");
      if (await window.folio.saveAs(name, bytes)) {
        if (unread.length) setUnread(unread);
        else onClose();
      } else setProblem("");
    } catch {
      // The problem is already set.
    }
    setState("ready");
  };

  if (unread.length) {
    return (
      <Dialog label="Export" onClose={onClose}>
        <h2>Saved, but not complete</h2>
        <p>
          {unread.length === 1 ? "Page" : "Pages"} {list.format(unread.map(String))} can't be read, so {unread.length === 1 ? "it's" : "they're"} empty in the PDF.
        </p>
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
            <span>{pages ? "Paper" : "Background"}</span>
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
