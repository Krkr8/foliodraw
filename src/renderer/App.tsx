import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentKind, TreeNode } from "../shared/types";
import { SaveProblems } from "./editor/SaveProblems";
import { currentSessions, dropSessions, followSessions, pathsById, relocateSessions, saveAll } from "./editor/sessions";
import { Editor } from "./editor/Editor";
import { penUp } from "./penUp";
import { allFinished } from "./running";
import { SettingsDialog } from "./settings/SettingsDialog";
import { Sidebar, type Wanted } from "./sidebar/Sidebar";
import { UpdateBanner } from "./update/UpdateBanner";
import { Welcome } from "./Welcome";

const has = (nodes: TreeNode[], path: string): boolean => nodes.some((node) => node.path === path || (node.type === "folder" && has(node.children, path)));

export function App() {
  return (
    <>
      <Workspace />
      <UpdateBanner />
    </>
  );
}

interface Opened {
  path: string | null;
  /** Another document gets another key; a rename doesn't, so the editor stays. */
  key: number;
}

function Workspace() {
  const { vault } = window.folio;
  const [root, setRoot] = useState<string | null>(); // undefined while loading
  const [unreadable, setUnreadable] = useState(false);
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [opened, setOpenedState] = useState<Opened>({ path: null, key: 0 });
  // Read and changed by work that waited for the disk, when a render's values are out of date.
  const current = useRef({ opened, nodes });
  /** The name of the document that was open until another computer deleted it. */
  const [deleted, setDeleted] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const start = (kind: DocumentKind) => setWanted({ kind, times: (wanted?.times ?? 0) + 1 });

  const setOpened = (next: Opened) => {
    current.current.opened = next;
    setOpenedState(next);
  };
  const setTree = (tree: TreeNode[]) => {
    current.current.nodes = tree;
    setNodes(tree);
  };
  const show = (path: string | null) => {
    setDeleted(null);
    setOpened({ path, key: current.current.opened.key + 1 });
  };

  const load = useCallback(async () => {
    const folder = await vault.root();
    try {
      if (folder) {
        const [tree, [last]] = await Promise.all([vault.tree(), vault.recent()]);
        setTree(tree);
        show(last && has(tree, last) ? last : null);
      }
      setUnreadable(false);
    } catch {
      setUnreadable(true);
    }
    setRoot(folder);
  }, []);

  const refresh = useCallback(async () => {
    const before = pathsById(current.current.nodes);
    const tree = await vault.tree();
    setTree(tree);
    const paths = pathsById(tree);
    followSessions(paths);
    // Something else renamed or moved the open document.
    const { opened } = current.current;
    if (!opened.path || has(tree, opened.path)) return;
    const id = [...before].find(([, path]) => path === opened.path)?.[0];
    const now = id && paths.get(id);
    if (!now) return;
    setOpened({ ...opened, path: now });
    void vault.opened(now);
  }, []);

  useEffect(() => void load(), []);
  useEffect(() => {
    const look = () => void refresh().catch(() => {}); // the vault may be gone for now
    const stop = vault.onChange(look);
    addEventListener("focus", look);
    return () => {
      stop();
      removeEventListener("focus", look);
    };
  }, []);
  useEffect(() => window.folio.onBeforeClose(saveAll, allFinished), []);
  useEffect(() => window.folio.sync.onSave(async (path) => (await penUp(), saveAll(path))), []);
  useEffect(
    () =>
      window.folio.sync.onTrashed((path) => {
        // Something drawn in the last moment is still in the history.
        for (const { path: at, state, page } of currentSessions()) if (at === path && state !== "saved") void vault.keepVersion(page).catch(() => {});
        dropSessions(path);
        if (current.current.opened.path !== path) return;
        show(null);
        void vault.opened(null);
        setDeleted(path.split("/").at(-1)!.replace(/\.folio$/, ""));
      }),
    [],
  );

  const open = (path: string | null) => {
    if (path === current.current.opened.path) return;
    show(path);
    void vault.opened(path);
  };

  const changeVault = async (folder: string) => {
    try {
      await saveAll();
    } catch {
      throw new Error("Your last changes couldn't be saved, so the folder stays the same.");
    }
    await vault.use(folder).catch(() => {
      throw new Error(`FolioDraw can't write to ${folder}.`);
    });
    dropSessions();
    await load();
  };

  if (root === undefined) return null;
  if (root === null || unreadable) return <Welcome unreadable={unreadable ? root : null} onReady={() => void load()} />;
  return (
    <div className="app">
      <Sidebar
        vaultName={root.split(/[\\/]/).filter(Boolean).at(-1) ?? root}
        nodes={nodes}
        openPath={opened.path}
        openKey={() => current.current.opened.key}
        onOpen={open}
        onChanged={refresh}
        onRelocate={(from, to) => {
          relocateSessions(from, to);
          const { opened } = current.current;
          if (opened.path === from || opened.path?.startsWith(`${from}/`)) setOpened({ ...opened, path: to + opened.path.slice(from.length) });
        }}
        wanted={wanted}
        onSettings={() => setShowSettings(true)}
      />
      {opened.path ? (
        <main className="editor">
          <Editor key={opened.key} path={opened.path} />
        </main>
      ) : (
        <main className="screen" data-screen="empty">
          <div>
            <h1>Nothing is open</h1>
            {deleted && (
              <p role="status">
                <bdi>{deleted}</bdi> was deleted on another computer. This computer still has it in the vault's trash (.foliodraw/trash).
              </p>
            )}
            <p>Pick something from the files on the left, start with a new whiteboard or notebook, or write on a PDF.</p>
            <div className="screen-actions">
              <button className="primary" onClick={() => start("whiteboard")}>
                New whiteboard
              </button>
              <button onClick={() => start("notebook")}>New notebook</button>
              <button onClick={() => start("pdf")}>Import PDF…</button>
            </div>
          </div>
        </main>
      )}
      <SaveProblems />
      {showSettings && <SettingsDialog vault={root} onVault={changeVault} onClose={() => setShowSettings(false)} />}
    </div>
  );
}
