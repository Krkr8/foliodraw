import { useEffect, useState } from "react";
import type { OpenDocument } from "../../shared/types";
import { Notebook } from "../notebook/Notebook";
import { BrokenBoard, ErrorBoundary } from "./ErrorBoundary";
import { openPage, type Session } from "./sessions";
import { Whiteboard } from "./Whiteboard";

type Opened = { kind: "whiteboard"; session: Session } | { kind: "pages"; document: OpenDocument };

/** One open document. Give it a new key for another document; a rename doesn't need one. */
export function Editor({ path }: { path: string }) {
  const [opened, setOpened] = useState<Opened | "broken" | null>(null);
  const [notices, setNotices] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    const open = async () => {
      const document = await window.folio.vault.open(path);
      const { kind, id } = document.document;
      const what = kind === "pdf" ? "document" : kind;
      const { skipped, unreadable, pages } = document;
      const notices = skipped.length ? [`This ${what}'s folder has files FolioDraw doesn't use, perhaps second copies from a sync program: ${skipped.join(", ")}`] : [];
      if (unreadable.length) notices.push(`${unreadable.length === 1 ? "One page" : `${unreadable.length} pages`} of this ${what} can't be read right now. The files are still in its folder.`);
      if (kind !== "whiteboard") {
        if (!current) return;
        setOpened({ kind: "pages", document });
      } else {
        const { session, recovered } = await openPage(path, id, pages[0]!.id);
        if (!current) return;
        setOpened({ kind, session });
        if (recovered) notices.unshift("This whiteboard's file was damaged. You're seeing its last good version; the damaged file is still in its folder.");
      }
      setNotices(notices);
    };
    open().catch(() => current && setOpened("broken"));
    return () => void (current = false);
  }, []);

  if (opened === null) return null;
  if (opened === "broken") return <BrokenBoard />;
  return (
    <ErrorBoundary fallback={<BrokenBoard />}>
      {opened.kind === "whiteboard" ? (
        <Whiteboard session={opened.session} />
      ) : (
        <Notebook path={path} opened={opened.document} onNotice={(notice) => setNotices((notices) => (notices.includes(notice) ? notices : [...notices, notice]))} />
      )}
      {notices.length > 0 && (
        <div className="recovered" role="status" aria-label="Recovered">
          <div>
            {notices.map((notice) => (
              <p key={notice}>{notice}</p>
            ))}
          </div>
          <button onClick={() => setNotices([])}>OK</button>
        </div>
      )}
    </ErrorBoundary>
  );
}
