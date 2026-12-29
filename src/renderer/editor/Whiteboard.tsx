import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { HistoryDialog } from "../history/HistoryDialog";
import { ExportIcon, HistoryIcon } from "../icons";
import { HoldEraser } from "../pen/HoldEraser";
import { attachPenInput } from "../pen/penInput";
import { rememberedPen, rememberPen } from "../pen/rememberPen";
import { currentSettings, useSettings } from "../settings/useSettings";
import { chooseTheme, currentTheme } from "../theme";
import { BrokenBoard, ErrorBoundary } from "./ErrorBoundary";
import { ExportDialog } from "./ExportDialog";
import { loadLibrary, saveLibrary } from "./library";
import { openSession, type Session } from "./sessions";
import "./editor.css";

/** One open document. Give it a new key for another document; a rename doesn't need one. */
export function Whiteboard({ path }: { path: string }) {
  const [session, setSession] = useState<Session | "broken" | null>(null);
  const [notices, setNotices] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    openSession(path).then(
      ({ session, recovered, skipped }) => {
        if (!current) return;
        setSession(session);
        setNotices([
          ...(recovered ? ["This whiteboard's file was damaged. You're seeing its last good version; the damaged file is still in its folder."] : []),
          ...(skipped.length ? [`This whiteboard's folder has files FolioDraw doesn't use, perhaps second copies from a sync program: ${skipped.join(", ")}`] : []),
        ]);
      },
      () => current && setSession("broken"),
    );
    return () => void (current = false);
  }, []);

  if (session === null) return null;
  if (session === "broken") return <BrokenBoard />;
  return (
    <ErrorBoundary fallback={<BrokenBoard />}>
      <Board session={session} />
      {notices.length > 0 && (
        <div className="recovered" role="status" aria-label="Recovered">
          {notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
          <button onClick={() => setNotices([])}>OK</button>
        </div>
      )}
    </ErrorBoundary>
  );
}

function Board({ session }: { session: Session }) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const { eraserSide } = useSettings();
  const host = useRef<HTMLDivElement>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [initialData] = useState(
    () =>
      ({
        elements: session.shapes(),
        appState: { ...session.page.appState, ...rememberedPen(), theme: currentTheme() },
        libraryItems: loadLibrary(),
        scrollToContent: true,
      }) satisfies ExcalidrawInitialDataState,
  );

  useEffect(() => {
    if (!api) return;
    session.attach(api);
    void session.images.load(session.path, session.page.elements).then((files) => api.addFiles(files));
    if (window.folio.isTest) (window as unknown as { __excalidraw: ExcalidrawImperativeAPI }).__excalidraw = api;

    const save = () => void session.flush().catch(() => {});
    // A half-written file fails to load; the next change or save tries again.
    const check = () => void session.check().catch(() => {});
    const forget = window.folio.vault.onChange((paths) => {
      if (paths.includes(`${session.path}/pages/${session.page.folio.id}.json`)) check();
    });
    addEventListener("blur", save);
    addEventListener("focus", check);
    return () => {
      removeEventListener("blur", save);
      removeEventListener("focus", check);
      forget();
      session.detach(api);
    };
  }, [api]);

  useEffect(() => (api ? attachPenInput(host.current!, api, currentSettings) : undefined), [api]);

  return (
    <div className="board" ref={host}>
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        onChange={(elements, appState, files) => {
          chooseTheme(appState.theme);
          rememberPen(appState);
          if (appState.openDialog?.name === "imageExport") {
            // Excalidraw's shortcut for its own export, which leaves out the Arabic font.
            api?.updateScene({ appState: { openDialog: null } });
            setShowExport(true);
          }
          if (!appState.isLoading) session.changed(elements, appState.viewBackgroundColor, files);
        }}
        onLibraryChange={saveLibrary}
        onLinkOpen={(element, event) => {
          event.preventDefault(); // Excalidraw would open some links in place of the app
          if (/^(https?|mailto):/i.test(element.link ?? "")) window.open(element.link!);
        }}
        // Shortcuts work right away, without clicking the canvas first.
        handleKeyboardGlobally
        autoFocus
        // The vault takes care of opening and saving.
        UIOptions={{ canvasActions: { loadScene: false, export: false, saveToActiveFile: false, saveAsImage: false } }}
      >
        <MainMenu>
          <MainMenu.Item icon={<ExportIcon />} shortcut="Ctrl+Shift+E" onSelect={() => setShowExport(true)}>
            Export…
          </MainMenu.Item>
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.Item icon={<HistoryIcon />} onSelect={() => setShowHistory(true)}>Version history</MainMenu.Item>
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
      {api && <HoldEraser api={api} side={eraserSide} />}
      {showExport && api && <ExportDialog api={api} name={session.name} onClose={() => setShowExport(false)} />}
      {showHistory && (
        <HistoryDialog
          pageId={session.page.folio.id}
          loadImages={(version) => session.images.load(session.path, version.elements)}
          onRestore={(version) => session.restore(version)}
          onClose={() => setShowHistory(false)}
        />
      )}
    </div>
  );
}
