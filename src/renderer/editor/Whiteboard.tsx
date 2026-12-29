import { useState } from "react";
import { Board } from "./Board";
import { wholeCanvas } from "./canvas";
import { whiteboardSource } from "./exporting";
import type { Session } from "./sessions";

export function Whiteboard({ session }: { session: Session }) {
  const [start] = useState(() => ({ elements: session.shapes(), appState: session.page.appState, scrollToContent: true }));
  return (
    <Board
      start={start}
      hasBackground
      exportSource={(api) => whiteboardSource(api, session.name)}
      page={() => session}
      onChange={(elements, { viewBackgroundColor }, files) => session.changed(elements, viewBackgroundColor, files)}
      onReady={(api) => {
        const canvas = wholeCanvas(api);
        session.attach(canvas);
        void session.loadImages({}).then((files) => api.addFiles(files));

        const save = () => void session.flush().catch(() => {});
        // A half-written file fails to load; the next change or save tries again.
        const check = () => void session.check().catch(() => {});
        const forget = window.folio.vault.onChange((paths) => {
          if (paths.includes(`${session.path}/pages/${session.id}.json`)) check();
        });
        addEventListener("blur", save);
        addEventListener("focus", check);
        return () => {
          removeEventListener("blur", save);
          removeEventListener("focus", check);
          forget();
          session.detach(canvas);
        };
      }}
    />
  );
}
