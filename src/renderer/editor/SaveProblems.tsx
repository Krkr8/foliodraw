import { useSyncExternalStore } from "react";
import { currentSessions, watchSessions, type Session } from "./sessions";
import "./editor.css";

/** Says which documents have changes that couldn't be saved, also after another one was opened. */
export function SaveProblems() {
  const sessions = useSyncExternalStore(watchSessions, currentSessions);
  // A notebook has a session for each page, but one message is enough.
  const documents = (some: (session: Session) => boolean) => [...new Map(sessions.filter(some).map((session) => [session.docId, session])).values()];
  const failed = documents(({ state }) => state === "failed");
  const linked = documents(({ images }) => images.unsavable.size > 0);
  if (!failed.length && !linked.length) return null;
  return (
    <div className="save-problem" role="alert">
      {failed.map(({ docId, name }) => (
        <p key={docId}>
          Couldn't save your last changes to <bdi>{name}</bdi>. Trying again…
        </p>
      ))}
      {linked.map(({ docId, name }) => (
        <p key={docId}>
          A picture in <bdi>{name}</bdi> is only a link to the web, so FolioDraw can't save it. Copy the picture itself to keep it.
        </p>
      ))}
    </div>
  );
}
