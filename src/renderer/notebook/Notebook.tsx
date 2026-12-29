import type { AppState, ExcalidrawImperativeAPI, NormalizedZoomValue } from "@excalidraw/excalidraw/types";
import { useRef, useState } from "react";
import { layout, slotAt } from "../../shared/strip";
import type { OpenDocument, PageHead } from "../../shared/types";
import { Board } from "../editor/Board";
import { onSaveAll, openPage, type Session } from "../editor/sessions";
import { keepInReach, placeOf, startAt, viewOf, type Look } from "./look";
import { createPageStore, type PageStore } from "./pageStore";
import { Paper, type PaperHandle } from "./Paper";
import { lastPlace, rememberPlace } from "./places";

interface Props {
  /** Changes when the notebook is renamed or moved. */
  path: string;
  opened: OpenDocument;
  onNotice(notice: string): void;
}

const lookOf = ({ scrollX, scrollY, zoom, width, height }: AppState): Look => ({ scrollX, scrollY, zoom: zoom.value, width, height });
const sameLook = (a: Look, b: Look) => (Object.keys(a) as (keyof Look)[]).every((key) => a[key] === b[key]);

/** A notebook: its pages below each other on one canvas. */
export function Notebook({ path, opened, onNotice }: Props) {
  const { vault } = window.folio;
  const docId = opened.document.id;
  // Everything here is read and changed by events, when a render's values are out of date.
  const now = useRef({ path, pages: opened.pages, document: opened.document, page: opened.pages[0]!.id, look: null as Look | null });
  now.current.path = path;
  const paper = useRef<PaperHandle>(null);
  const board = useRef<{ api: ExcalidrawImperativeAPI; store: PageStore<Session> } | null>(null);
  const [start] = useState(() => ({ elements: [], appState: { viewBackgroundColor: "transparent" } }));

  const numberOf = (pageId: string) => now.current.pages.findIndex(({ id }) => id === pageId) + 1;

  const load = async (pageId: string) => {
    const { session, recovered } = await openPage(now.current.path, docId, pageId);
    if (recovered) onNotice(`Page ${numberOf(pageId)} was damaged. You're seeing its last good version; the damaged file is still in the notebook's folder.`);
    return session;
  };

  const drawPaper = () => {
    const { look, pages, document } = now.current;
    if (!look || !board.current) return;
    const { store } = board.current;
    const { side, paper: usual } = document.notebook!;
    const own = new Map(pages.map(({ id, paper }) => [id, paper?.v]));
    const loaded = new Set(store.loaded());
    paper.current?.draw(store.slots, look, {
      side: side.v,
      paperOf: (id) => own.get(id) ?? usual.v,
      noteOn: (id) => (store.failed.has(id) ? "This page can't be read." : store.tooMuch && !loaded.has(id) ? "Zoom in to see this page." : null),
    });
  };

  /** Follows the window: loads pages, remembers the place, and keeps the pages in reach. */
  const looked = (state: AppState) => {
    const { look: before } = now.current;
    const { api, store } = board.current!;
    const { slots } = store;
    const look = lookOf(state);
    if (before && sameLook(before, look)) return;
    // The pages stay in the middle when the window or the sidebar changes its width.
    const wider = before ? (look.width - before.width) / 2 / look.zoom : 0;
    const reach = keepInReach(slots, { ...look, scrollX: look.scrollX + wider });
    now.current.look = { ...look, ...reach };
    if (reach.scrollX !== look.scrollX || reach.scrollY !== look.scrollY) api.updateScene({ appState: reach });
    const view = viewOf(now.current.look);
    now.current.page = slotAt(slots, (view.top + view.bottom) / 2).id;
    rememberPlace(docId, placeOf(slots, now.current.page, now.current.look));
    drawPaper();
    void store.show(view);
  };

  const arrange = async (pages: PageHead[]) => {
    now.current.pages = pages;
    await board.current?.store.rearrange(layout(pages), now.current.page);
    now.current.look = null;
    if (board.current) looked(board.current.api.getAppState());
  };

  /** Something else may have added, moved or deleted pages. */
  const refresh = async () => {
    const { pages, document } = await vault.open(now.current.path);
    if (JSON.stringify(document) !== JSON.stringify(now.current.document)) {
      now.current.document = document;
      drawPaper();
    }
    if (pages.length && JSON.stringify(pages) !== JSON.stringify(now.current.pages)) await arrange(pages);
  };

  const onReady = (api: ExcalidrawImperativeAPI) => {
    const store = createPageStore<Session>({
      api,
      slots: layout(now.current.pages),
      load,
      onLoaded() {
        drawPaper();
        for (const id of store.failed) onNotice(`Page ${numberOf(id)} is damaged and there's no earlier version of it. Its file is still in the notebook's folder.`);
      },
    });
    board.current = { api, store };
    const { zoom, ...scroll } = startAt(store.slots, lastPlace(docId), api.getAppState());
    api.updateScene({ appState: { ...scroll, zoom: { value: zoom as NormalizedZoomValue } } });

    const quietly = (action: Promise<unknown>) => void action.catch(() => {}); // the next change or save tries again
    const save = () => quietly(store.flush());
    const check = (paths?: string[]) => {
      quietly(refresh());
      for (const id of store.loaded()) if (!paths || paths.includes(`${now.current.path}/pages/${id}.json`)) quietly(store.session(id)!.check());
    };
    const onFocus = () => check();
    const forget = vault.onChange((paths) => paths.some((changed) => changed.startsWith(`${now.current.path}/`)) && check(paths));
    const stop = onSaveAll(store.sync);
    addEventListener("blur", save);
    addEventListener("focus", onFocus);
    return () => {
      removeEventListener("blur", save);
      removeEventListener("focus", onFocus);
      forget();
      stop();
      store.close();
      board.current = null;
    };
  };

  return (
    <Board
      start={start}
      hasBackground={false}
      behind={<Paper ref={paper} />}
      name={() => now.current.path.split("/").at(-1)!.replace(/\.folio$/, "")}
      page={() => board.current?.store.session(now.current.page)}
      onReady={onReady}
      onChange={(elements, state) => {
        if (board.current?.store.changed(elements, state)) looked(state);
      }}
    />
  );
}
