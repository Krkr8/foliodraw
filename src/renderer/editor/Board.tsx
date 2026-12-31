import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { HistoryDialog } from "../history/HistoryDialog";
import { ExportIcon, HistoryIcon } from "../icons";
import { HoldEraser } from "../pen/HoldEraser";
import { attachPenInput } from "../pen/penInput";
import { rememberedPen, rememberPen } from "../pen/rememberPen";
import { currentSettings, useSettings } from "../settings/useSettings";
import { chooseTheme, currentTheme } from "../theme";
import { ExportDialog } from "./ExportDialog";
import type { ExportSource } from "./exporting";
import { loadLibrary, saveLibrary } from "./library";
import { attachNoteInk } from "./noteInk";
import { StickyNotes } from "./StickyNotes";
import type { Session } from "./sessions";
import type { Area } from "./stickyNote";
import "./editor.css";

interface Props {
  start: Pick<ExcalidrawInitialDataState, "elements" | "appState" | "scrollToContent">;
  /** Called once Excalidraw shows `start`. What it returns runs when the board closes, while Excalidraw still has its shapes. */
  onReady(api: ExcalidrawImperativeAPI): () => void;
  onChange(elements: readonly ExcalidrawElement[], state: AppState, files: BinaryFiles): void;
  /** What the export window offers. */
  exportSource(api: ExcalidrawImperativeAPI): ExportSource;
  /** The page whose history the menu shows. */
  page(): Session | undefined;
  /** False if the pages are drawn behind the canvas, so it has no background of its own. */
  hasBackground: boolean;
  /** More entries for the main menu. */
  menu?: ReactNode;
  /** Where a new sticky note may go, in canvas units; everywhere without it. */
  noteArea?(): Area | null;
  /** Lies behind the canvas. */
  behind?: ReactNode;
  children?: ReactNode;
}

/** The ones Excalidraw offers for texts, 200 KB together. */
const TEXT_FONTS = ["Excalifont", "Nunito", "Lilita One", "Comic Shanns"];
/** Each has several files, for example one for Cyrillic letters. */
const loadTextFonts = () => Promise.all([...document.fonts].filter(({ family }) => TEXT_FONTS.includes(family.replaceAll('"', ""))).map((font) => font.load()));

/** Excalidraw with everything FolioDraw adds to it, for whiteboards and notebooks. */
export function Board({ start, onReady, onChange, exportSource, page, hasBackground, menu, noteArea, behind, children }: Props) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  /** Excalidraw sets itself up with the start data first; before that, it would replace what's put on it. */
  const [ready, setReady] = useState(false);
  const { eraserSide } = useSettings();
  const host = useRef<HTMLDivElement>(null);
  const [historyOf, setHistoryOf] = useState<Session>();
  const [exporting, setExporting] = useState<ExportSource>();
  const [initialData] = useState(
    () => ({ ...start, appState: { ...start.appState, ...rememberedPen(), theme: currentTheme() }, libraryItems: loadLibrary() }) satisfies ExcalidrawInitialDataState,
  );

  // A layout effect ends before Excalidraw is taken down; an ordinary one, after.
  useLayoutEffect(() => {
    if (!api || !ready) return;
    const close = onReady(api);
    if (window.folio.isTest) (window as unknown as { __excalidraw: ExcalidrawImperativeAPI }).__excalidraw = api;
    return close;
  }, [api, ready]);
  // Excalidraw loads a font when it first draws a text, but has already measured it by then. A pasted
  // text got the size it would have in another font, and exports cut it off.
  useEffect(() => void (ready && loadTextFonts().catch(() => {})), [ready]);
  useEffect(() => (api ? attachPenInput(host.current!, api, currentSettings) : undefined), [api]);
  useEffect(() => (api ? attachNoteInk(host.current!, api) : undefined), [api]);

  return (
    <div className={`board ${hasBackground ? "" : "notebook"}`} ref={host}>
      {behind}
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        onChange={(elements, appState, files) => {
          chooseTheme(appState.theme);
          rememberPen(appState);
          if (appState.openDialog?.name === "imageExport") {
            // Excalidraw's shortcut for its own export, which leaves out the Arabic font.
            api?.updateScene({ appState: { openDialog: null } });
            if (api) setExporting(exportSource(api));
          }
          if (appState.isLoading) return;
          setReady(true);
          onChange(elements, appState, files);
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
        UIOptions={{ canvasActions: { loadScene: false, export: false, saveToActiveFile: false, saveAsImage: false, ...(!hasBackground && { clearCanvas: false, changeViewBackgroundColor: false }) } }}
      >
        <MainMenu>
          <MainMenu.Item icon={<ExportIcon />} shortcut="Ctrl+Shift+E" onSelect={() => api && setExporting(exportSource(api))}>
            Export…
          </MainMenu.Item>
          {menu}
          {/* In a notebook it would find only what is on the pages near the view. */}
          {hasBackground && <MainMenu.DefaultItems.SearchMenu />}
          <MainMenu.Item icon={<HistoryIcon />} onSelect={() => setHistoryOf(page())}>Version history</MainMenu.Item>
          <MainMenu.DefaultItems.Help />
          {hasBackground && <MainMenu.DefaultItems.ClearCanvas />}
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          {hasBackground && <MainMenu.DefaultItems.ChangeCanvasBackground />}
        </MainMenu>
      </Excalidraw>
      {children}
      {api && ready && <StickyNotes api={api} area={() => noteArea?.() ?? null} />}
      {api && <HoldEraser api={api} side={eraserSide} />}
      {exporting && <ExportDialog source={exporting} onClose={() => setExporting(undefined)} />}
      {historyOf && (
        <HistoryDialog
          pageId={historyOf.id}
          loadImages={(version) => historyOf.images.load(historyOf.path, version.elements)}
          onRestore={(version) => historyOf.restore(version)}
          onClose={() => setHistoryOf(undefined)}
        />
      )}
    </div>
  );
}
