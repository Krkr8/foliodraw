import { useState } from "react";
import type { SyncPreview } from "../../shared/sync";
import { describe, useSync } from "./useSync";

const documents = (count: number) => (count === 1 ? "1 document" : `${count} documents`);

/** What will happen, before it does. */
function plan({ here, there, both }: SyncPreview): string {
  const own = here === 1 ? "Your document" : `Your ${here} documents`;
  if (!there) return `${here ? `${own} will be copied into this folder. ` : ""}Choose the same folder in FolioDraw on your other computers, and all of them will have the same documents.`;
  const theirs = `There ${there === 1 ? "is" : "are"} ${documents(there)} from another computer in this folder. `;
  if (both === there && both === here) return `${theirs}They are the same ones as in your vault. From now on, changes go both ways.`;
  return `${theirs}${there === 1 ? "It" : "They"} will be added to your vault${here ? `, and ${own.toLowerCase()} to the folder` : ""}. Nothing is replaced: if both have the same document, everything written in either stays.`;
}

export function SyncSettings() {
  const { sync, vault } = window.folio;
  const { folder, status } = useSync();
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const attempt = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem("");
    await action().catch((error: Error) => setProblem(error.message));
    setBusy(false);
  };
  const choose = () =>
    attempt(async () => {
      const chosen = await vault.pick();
      if (chosen) setPreview(await sync.preview(chosen));
    });
  const start = () =>
    attempt(async () => {
      await sync.use(preview!.folder);
      setPreview(null);
    });
  const turnOff = () => {
    setPreview(null);
    if (folder) void attempt(sync.off);
  };

  return (
    <section>
      <h3>Sync</h3>
      <fieldset className="setting-choice" disabled={busy}>
        <legend>Keep my computers the same</legend>
        <label>
          <input type="radio" name="sync" checked={!folder && !preview} onChange={turnOff} />
          Off
        </label>
        <label>
          <input type="radio" name="sync" checked={!!(folder || preview)} onChange={() => void choose()} />A folder
        </label>
      </fieldset>
      {!folder && !preview && <p className="setting-note">Goes through a folder that another program keeps the same on all your computers, such as Syncthing, Nextcloud or Dropbox.</p>}
      {problem && <p role="alert">{problem}</p>}
      {preview && (
        <>
          <p>
            <bdi>{preview.folder}</bdi>
          </p>
          <p className="setting-note">{plan(preview)}</p>
          <div className="setting-buttons">
            <button onClick={() => setPreview(null)}>Cancel</button>
            <button className="primary" disabled={busy} onClick={() => void start()}>
              Start syncing
            </button>
          </div>
        </>
      )}
      {folder && !preview && (
        <>
          <div className="setting-row">
            <bdi>{folder}</bdi>
            <button disabled={busy} onClick={() => void choose()}>
              Change folder
            </button>
          </div>
          <div className="setting-row">
            <span role="status">{describe(status)}</span>
            <button disabled={status.state === "syncing"} onClick={() => void sync.now()}>
              Sync now
            </button>
          </div>
        </>
      )}
    </section>
  );
}
