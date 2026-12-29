import { CaptureUpdateAction, Excalidraw, hashElementsVersion, MainMenu, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { keepDeleted } from "../../shared/keepDeleted";
import type { PageFile } from "../../shared/types";
import { restoreVersion } from "../../shared/restoreVersion";
import { HistoryDialog } from "../history/HistoryDialog";
import { ExportIcon, HistoryIcon } from "../icons";
import { HoldEraser } from "../pen/HoldEraser";
import { attachPenInput } from "../pen/penInput";
import { rememberedPen, rememberPen } from "../pen/rememberPen";
import { currentSettings, useSettings } from "../settings/useSettings";
import { chooseTheme, currentTheme } from "../theme";
import { ExportDialog } from "./ExportDialog";
import { ImageStore } from "./images";
import { loadLibrary, saveLibrary } from "./library";
import { setOpenBoard } from "./openBoard";
import { createSaver, type SaveState } from "./saver";
import "./editor.css";

type Remote = Parameters<typeof reconcileElements>[1];

/** Changes when any shape or the background changes. */
const fingerprint = (elements: readonly ExcalidrawElement[], background: string) => `${hashElementsVersion(elements)} ${elements.length} ${background}`;

/** One open document. Give it a new key for another document; `path` may change when it's renamed. */
export function Whiteboard({ path }: { path: string }) {
  const { vault } = window.folio;
  const [page, setPage] = useState<PageFile | "missing" | null>(null);
  const [recovered, setRecovered] = useState(false);

  useEffect(() => {
    vault.open(path).then(
      ({ pages, recovered }) => {
        setPage(pages[0] ?? "missing");
        setRecovered(recovered);
      },
      () => setPage("missing"),
    );
  }, []);

  if (page === null) return null;
  if (page === "missing")
    return (
      <div className="screen" data-screen="broken">
        <div>
          <h1>This whiteboard can't be opened</h1>
          <p>Its file is missing or damaged. Nothing was changed.</p>
        </div>
      </div>
    );
  return (
    <>
      <Board path={path} loaded={page} />
      {recovered && (
        <div className="recovered" role="status" aria-label="Recovered">
          <p>This whiteboard's file was damaged. You're seeing its last good version; the damaged file is still in its folder.</p>
          <button onClick={() => setRecovered(false)}>OK</button>
        </div>
      )}
    </>
  );
}

function Board({ path, loaded }: { path: string; loaded: PageFile }) {
  const { vault } = window.folio;
  const [state, setState] = useState<SaveState>("saved");
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const { eraserSide } = useSettings();
  const host = useRef<HTMLDivElement>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const current = useRef({ path, api });
  current.current = { path, api };

  // Everything that lives as long as this document is open.
  const [board] = useState(() => {
    const images = new ImageStore();
    const elements = restoreElements(loaded.elements, null);
    let last = loaded; // what's on disk, or on its way there
    let seen = fingerprint(elements, loaded.appState.viewBackgroundColor);

    const saver = createSaver({
      onState: setState,
      async write(page) {
        const { path, api } = current.current;
        // Images first, so a page never refers to one that isn't there.
        await images.save(path, page.elements, api?.getFiles() ?? {});
        await vault.writePage(path, page);
      },
    });

    return {
      saver,
      images,
      initialData: { elements, appState: { ...loaded.appState, ...rememberedPen(), theme: currentTheme() }, libraryItems: loadLibrary(), scrollToContent: true } satisfies ExcalidrawInitialDataState,
      changed(elements: readonly ExcalidrawElement[], background: string) {
        const now = fingerprint(elements, background);
        if (now === seen) return;
        seen = now;
        last = { ...last, elements: keepDeleted(last.elements, elements), appState: { viewBackgroundColor: background } };
        saver.changed(last);
      },
      /** Something else changed the file: combine it with what's on the canvas. */
      async changedOutside() {
        const { path, api } = current.current;
        if (!api) return;
        const remote = await vault.readPage(path, loaded.folio.id);
        const files = await images.load(path, remote.elements, api.getFiles());
        // Read the canvas only now: it may have changed while the file was loading.
        const local = api.getSceneElementsIncludingDeleted();
        const merged = reconcileElements(local, restoreElements(remote.elements, null) as unknown as Remote, api.getAppState());
        api.addFiles(files);
        api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
      },
      async restore(version: PageFile) {
        const { path, api } = current.current;
        if (!api) return;
        // What's here now goes into the history first, so restoring can be undone there too.
        await saver.flush();
        await vault.recordVersion(path, loaded.folio.id);
        api.addFiles(await images.load(path, version.elements, api.getFiles()));
        api.updateScene({
          elements: restoreVersion(api.getSceneElementsIncludingDeleted(), restoreElements(version.elements, null)),
          appState: { viewBackgroundColor: version.appState.viewBackgroundColor },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        await saver.flush();
      },
    };
  });

  useEffect(() => {
    const save = () => void board.saver.flush().catch(() => {});
    const forget = setOpenBoard(() => board.saver.flush());
    addEventListener("blur", save);
    return () => {
      removeEventListener("blur", save);
      forget();
      save();
    };
  }, []);

  useEffect(
    () =>
      vault.onChange((paths) => {
        if (!paths.includes(`${current.current.path}/pages/${loaded.folio.id}.json`)) return;
        // A half-written file fails to load; the next change report brings the rest.
        board.changedOutside().catch(() => {});
      }),
    [],
  );

  useEffect(() => (api ? attachPenInput(host.current!, api, currentSettings) : undefined), [api]);

  useEffect(() => {
    if (!api) return;
    void board.images.load(path, loaded.elements).then((files) => api.addFiles(files));
    if (window.folio.isTest) (window as unknown as { __excalidraw: ExcalidrawImperativeAPI }).__excalidraw = api;
  }, [api]);

  return (
    <div className="board" ref={host}>
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={board.initialData}
        onChange={(elements, appState) => {
          chooseTheme(appState.theme);
          rememberPen(appState);
          if (appState.openDialog?.name === "imageExport") {
            // Excalidraw's shortcut for its own export, which leaves out the Arabic font.
            api?.updateScene({ appState: { openDialog: null } });
            setShowExport(true);
          }
          if (!appState.isLoading) board.changed(elements, appState.viewBackgroundColor);
        }}
        onLibraryChange={saveLibrary}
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
      {showExport && api && <ExportDialog api={api} name={path.split("/").at(-1)!.replace(/\.folio$/, "")} onClose={() => setShowExport(false)} />}
      {showHistory && (
        <HistoryDialog
          pageId={loaded.folio.id}
          loadImages={(version) => board.images.load(path, version.elements)}
          onRestore={board.restore}
          onClose={() => setShowHistory(false)}
        />
      )}
      {state === "failed" && (
        <p className="save-problem" role="alert">
          Couldn't save your last changes. Trying again…
        </p>
      )}
    </div>
  );
}
