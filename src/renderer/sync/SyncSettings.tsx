import { useEffect, useRef, useState } from "react";
import type { SyncPreview, SyncWay } from "../../shared/sync";
import { describe, useSync } from "./useSync";

const documents = (count: number) => (count === 1 ? "1 document" : `${count} documents`);

/** What will happen, before it does. */
function plan({ way, here, there, both }: SyncPreview): string {
  const [place, again] = way === "folder" ? ["this folder", "Choose the same folder in"] : ["your Google Drive", "Sign in to the same account with"];
  const own = here === 1 ? "Your document" : `Your ${here} documents`;
  if (!there) return `${here ? `${own} will be copied into ${place}. ` : ""}${again} FolioDraw on your other computers, and all of them will have the same documents.`;
  const theirs = `There ${there === 1 ? "is" : "are"} ${documents(there)} from another computer in ${place}. `;
  if (both === there && both === here) return `${theirs}They are the same ones as in your vault. From now on, changes go both ways.`;
  return `${theirs}${there === 1 ? "It" : "They"} will be added to your vault${here ? `, and ${own.toLowerCase()} to ${way === "folder" ? "the folder" : "Google Drive"}` : ""}. Nothing is replaced: if both have the same document, everything written in either stays.`;
}

export function SyncSettings() {
  const { sync, vault } = window.folio;
  const { way, folder, canUseDrive, status } = useSync();
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  /** The answer to a sign-in that was given up doesn't count any more. */
  const attempts = useRef(0);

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
  const signIn = async () => {
    const own = ++attempts.current;
    setPreview(null);
    setProblem("");
    setSigningIn(true);
    const [found, error] = await sync.signIn().then(
      (preview) => [preview, null] as const,
      (error: Error) => [null, error] as const,
    );
    if (own !== attempts.current) return;
    setSigningIn(false);
    setPreview(found);
    if (error) setProblem(error.message);
  };
  const giveUp = () => {
    attempts.current++;
    setSigningIn(false);
    setPreview(null);
    void sync.cancelSignIn();
  };
  useEffect(
    () => () => {
      attempts.current++;
      void window.folio.sync.cancelSignIn();
    },
    [],
  );
  const start = () =>
    attempt(async () => {
      await sync.use(preview!.folder);
      setPreview(null);
    });
  const choice: SyncWay | null = signingIn ? "drive" : (preview?.way ?? way);
  const choices: [SyncWay | null, string, () => void][] = [
    [null, "Off", () => (giveUp(), way && void attempt(sync.off))],
    ["folder", "A folder", () => (giveUp(), void choose())],
  ];
  if (canUseDrive) choices.push(["drive", "Google Drive", () => void signIn()]);

  return (
    <section>
      <h3>Sync</h3>
      <fieldset className="setting-choice" disabled={busy}>
        <legend>Keep my computers the same</legend>
        {choices.map(([which, name, pick]) => (
          <label key={name}>
            <input type="radio" name="sync" checked={choice === which} onChange={pick} />
            {name}
          </label>
        ))}
      </fieldset>
      {!choice && (
        <p className="setting-note">
          {canUseDrive ? "Goes through your own Google Drive, or through" : "Goes through"} a folder that another program keeps the same on all your computers, such as Syncthing, Nextcloud or Dropbox.
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      {signingIn && (
        <>
          <p role="status">Go on in your browser: Google asks there whether FolioDraw may use your Drive.</p>
          <p className="setting-note">FolioDraw can only see files it made itself. It doesn't get your name, your email address or any of your other files.</p>
          <div className="setting-buttons">
            <button onClick={giveUp}>Cancel</button>
          </div>
        </>
      )}
      {preview && (
        <>
          <p>{preview.way === "folder" ? <bdi>{preview.folder}</bdi> : "Signed in to Google Drive"}</p>
          <p className="setting-note">{plan(preview)}</p>
          {preview.isUnprotected && <p className="setting-note">This computer has no safe place for passwords, so your sign-in will be saved without encryption. Other programs you run could read it, and with it the files FolioDraw keeps in your Drive.</p>}
          <div className="setting-buttons">
            <button onClick={giveUp}>Cancel</button>
            <button className="primary" disabled={busy} onClick={() => void start()}>
              Start syncing
            </button>
          </div>
        </>
      )}
      {way && !preview && !signingIn && (
        <>
          <div className="setting-row">
            <bdi>{way === "folder" ? folder : "Google Drive"}</bdi>
            {way === "folder" && (
              <button disabled={busy} onClick={() => void choose()}>
                Change folder
              </button>
            )}
            {status.needsSignIn && <button onClick={() => void signIn()}>Sign in again</button>}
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
