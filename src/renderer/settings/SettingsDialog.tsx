import { useEffect, useState, type ReactNode } from "react";
import { ERASER_SIZES, type Settings } from "../../shared/settings";
import type { UpdateStatus } from "../../shared/update";
import { Dialog } from "../Dialog";
import { SyncSettings } from "../sync/SyncSettings";
import { changeSettings, useSettings } from "./useSettings";
import "./settings.css";

type Switches = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export function SettingsDialog({ vault, onVault, onClose }: { vault: string; onVault(folder: string): Promise<void>; onClose(): void }) {
  const settings = useSettings();
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => void window.folio.version().then(setVersion), []);

  const toggle = (name: Switches, label: string, detail?: ReactNode) => (
    <label className="setting">
      <input type="checkbox" aria-label={label} checked={settings[name]} onChange={(event) => void changeSettings({ [name]: event.target.checked })} />
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
    </label>
  );

  const changeFolder = async () => {
    const folder = await window.folio.vault.pick();
    if (!folder) return;
    setProblem("");
    await onVault(folder).catch((error: Error) => setProblem(error.message));
  };

  const check = async () => {
    setUpdate("Checking…");
    const status: UpdateStatus | null = await window.folio.update.check().catch(() => null);
    setUpdate(!status ? "The check didn't work. Are you online?" : status.state === "none" ? "This is the newest version." : `FolioDraw ${status.version} is available.`);
  };

  return (
    <Dialog label="Settings" onClose={onClose} className="settings">
      <h2>Settings</h2>
      <section>
        <h3>Pen and touch</h3>
        {toggle("sideButtonErases", "Side button erases", "Hold the button on your pen while you move it over what should go.")}
        {toggle("fingerScrolls", "One finger scrolls", "While the pen or eraser is active. Two fingers always zoom.")}
        {toggle("partialErase", "Erase only what the eraser touches", "Works on handwriting. When it's off, whole strokes and shapes go at once.")}
        <label className="setting-row">
          <span>Eraser size</span>
          <input
            type="range"
            {...ERASER_SIZES}
            disabled={!settings.partialErase}
            value={settings.eraserSize}
            onChange={(event) => void changeSettings({ eraserSize: event.target.valueAsNumber })}
          />
        </label>
        <fieldset className="setting-choice">
          <legend>“Hold to erase” button</legend>
          {(["left", "right"] as const).map((side) => (
            <label key={side}>
              <input type="radio" name="eraser-side" checked={settings.eraserSide === side} onChange={() => void changeSettings({ eraserSide: side })} />
              {side === "left" ? "Left" : "Right"}
            </label>
          ))}
        </fieldset>
      </section>
      <section>
        <h3>Files</h3>
        <div className="setting-row">
          <bdi>{vault}</bdi>
          <button onClick={() => void changeFolder()}>Change folder</button>
        </div>
        {problem && <p role="alert">{problem}</p>}
      </section>
      <SyncSettings />
      <section>
        <h3>Updates</h3>
        {toggle("checkForUpdates", "Check for updates by itself", "Once a day. Nothing is installed until you say so.")}
        <div className="setting-row">
          <span role="status">{update || `FolioDraw ${version}`}</span>
          <button onClick={() => void check()}>Check now</button>
        </div>
      </section>
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
