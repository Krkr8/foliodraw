import { exportToCanvas, getNonDeletedElements } from "@excalidraw/excalidraw";
import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import type { PageFile, Version } from "../../shared/types";
import { Dialog } from "../Dialog";
import { read } from "../editor/sessions";
import { currentTheme } from "../theme";
import "./history.css";

interface Props {
  pageId: string;
  loadImages(version: PageFile): Promise<BinaryFileData[]>;
  onRestore(version: PageFile): Promise<void>;
  onClose(): void;
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function HistoryDialog({ pageId, loadImages, onRestore, onClose }: Props) {
  const { vault } = window.folio;
  const [versions, setVersions] = useState<Version[]>();
  const [chosen, setChosen] = useState<string>();
  const [page, setPage] = useState<PageFile | null>(null);
  const [problem, setProblem] = useState("");
  const preview = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void vault.versions(pageId).then((versions) => {
      setVersions(versions);
      setChosen(versions[0]?.id);
    });
  }, []);

  useEffect(() => {
    if (!chosen) return;
    let current = true;
    setPage(null);
    setProblem("");
    void (async () => {
      try {
        const version = await vault.readVersion(pageId, chosen);
        const files: BinaryFiles = Object.fromEntries((await loadImages(version)).map((file) => [file.id, file]));
        const canvas = await exportToCanvas({
          elements: getNonDeletedElements(read(version.elements)),
          appState: { ...version.appState, exportWithDarkMode: currentTheme() === "dark", exportBackground: true },
          files,
          maxWidthOrHeight: 800,
        });
        if (!current) return;
        preview.current?.replaceChildren(canvas);
        setPage(version);
      } catch {
        if (current) setProblem("This version can't be read.");
      }
    })();
    return () => void (current = false);
  }, [chosen]);

  return (
    <Dialog label="Version history" onClose={onClose} className="history">
      <h2>Version history</h2>
      {versions?.length === 0 && <p>There are no earlier versions yet.</p>}
      <div className="history-columns">
        <ul
          role="listbox"
          aria-label="Versions"
          tabIndex={0}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            const next = step && versions?.[versions.findIndex(({ id }) => id === chosen) + step];
            if (next) setChosen(next.id);
          }}
        >
          {versions?.map(({ id, time, isConflict }) => (
            <li key={id} role="option" aria-selected={id === chosen} onClick={() => setChosen(id)}>
              {dateTime.format(time)}
              {isConflict && <small>Changed on two computers. This is the version that lost.</small>}
            </li>
          ))}
        </ul>
        <div className="history-preview" ref={preview} hidden={!!problem} />
        {problem && <p role="alert">{problem}</p>}
      </div>
      <div className="dialog-actions">
        <button onClick={onClose}>Close</button>
        <button
          className="primary"
          disabled={!page}
          onClick={() =>
            page &&
            void onRestore(page).then(onClose, () => setProblem("The version couldn't be restored, because the current drawing couldn't be saved first."))
          }
        >
          Restore
        </button>
      </div>
    </Dialog>
  );
}
