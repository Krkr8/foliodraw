import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useState } from "react";
import { Dialog } from "../Dialog";
import { exportWhiteboard, shapesToExport, type ExportFormat } from "./exporting";

const FORMATS: [ExportFormat, string, string][] = [
  ["png", "PNG image", "For chats, documents and printing"],
  ["svg", "SVG image", "Stays sharp at any size"],
  ["excalidraw", "Excalidraw file", "Can be edited again in Excalidraw"],
];

export function ExportDialog({ api, name, onClose }: { api: ExcalidrawImperativeAPI; name: string; onClose(): void }) {
  const [format, setFormat] = useState<ExportFormat>("png");
  const [background, setBackground] = useState(true);
  const [onlySelected, setOnlySelected] = useState(false);
  const [state, setState] = useState<"ready" | "saving" | "failed">("ready");
  const empty = shapesToExport(api, false).length === 0;
  const hasSelection = shapesToExport(api, true).length > 0;

  const save = async () => {
    setState("saving");
    try {
      const blob = await exportWhiteboard(api, format, { background, onlySelected });
      if (await window.folio.saveAs(`${name}.${format}`, new Uint8Array(await blob.arrayBuffer()))) onClose();
      else setState("ready");
    } catch {
      setState("failed");
    }
  };

  return (
    <Dialog label="Export" onClose={onClose} className="settings">
      <h2>Export</h2>
      <fieldset className="choices">
        <legend className="visually-hidden">Format</legend>
        {FORMATS.map(([value, label, detail]) => (
          <label className="setting" key={value}>
            <input type="radio" name="format" aria-label={label} checked={format === value} onChange={() => setFormat(value)} />
            <span>
              {label}
              <small>{detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <section>
        {format !== "excalidraw" && (
          <label className="setting">
            <input type="checkbox" checked={background} onChange={(event) => setBackground(event.target.checked)} />
            <span>Background</span>
          </label>
        )}
        {hasSelection && (
          <label className="setting">
            <input type="checkbox" checked={onlySelected} onChange={(event) => setOnlySelected(event.target.checked)} />
            <span>Only what's selected</span>
          </label>
        )}
      </section>
      {empty && <p>There's nothing to export yet. Draw something first.</p>}
      {state === "failed" && <p role="alert">This couldn't be saved. Try another folder.</p>}
      <div className="dialog-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={empty || state === "saving"} onClick={() => void save()}>
          Save
        </button>
      </div>
    </Dialog>
  );
}
