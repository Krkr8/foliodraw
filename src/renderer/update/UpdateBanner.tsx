import { useEffect, useState } from "react";
import type { UpdateStatus } from "../../shared/update";
import "./update.css";

export function UpdateBanner() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const [later, setLater] = useState<string>(); // the version put off until the next start

  useEffect(() => {
    void window.folio.update.get().then(setStatus);
    return window.folio.update.onChange(setStatus);
  }, []);

  if (!status || status.state === "none" || later === status.version) return null;
  const busy = status.state === "downloading" || status.state === "restarting";

  return (
    <div className="update-banner" role="status" aria-label="Update">
      {status.state === "downloading" && <p>Downloading FolioDraw {status.version}… {Math.round((status.progress ?? 0) * 100)}%</p>}
      {status.state === "restarting" && <p>Restarting into FolioDraw {status.version}…</p>}
      {status.state === "available" && <p>FolioDraw {status.version} is available.</p>}
      {status.state === "failed" && <p>FolioDraw {status.version} couldn't be installed. {status.error}</p>}
      {showNotes && status.notes && <pre>{status.notes}</pre>}
      {!busy && (
        <div className="update-actions">
          {status.notes && !showNotes && <button onClick={() => setShowNotes(true)}>What's new</button>}
          <button onClick={() => setLater(status.version)}>Later</button>
          <button className="primary" onClick={() => void window.folio.update.install()}>
            {status.kind === "manual" ? "Open download page" : status.state === "failed" ? "Try again" : "Update and restart"}
          </button>
        </div>
      )}
    </div>
  );
}
