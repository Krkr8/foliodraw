import { useCallback, useEffect, useRef, useState } from "react";
import type { TreeNode } from "../shared/types";
import { SaveProblems } from "./editor/SaveProblems";
import { dropSessions, followSessions, pathsById, relocateSessions, saveAll } from "./editor/sessions";
import { Whiteboard } from "./editor/Whiteboard";
import { SettingsDialog } from "./settings/SettingsDialog";
import { Sidebar } from "./sidebar/Sidebar";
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
  const [showSettings, setShowSettings] = useState(false);
  const [newWhiteboard, setNewWhiteboard] = useState(0);

  const setOpened = (next: Opened) => {
    current.current.opened = next;
    setOpenedState(next);
  };
  const setTree = (tree: TreeNode[]) => {
    current.current.nodes = tree;
    setNodes(tree);
  };
  const show = (path: string | null) => setOpened({ path, key: current.current.opened.key + 1 });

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
  useEffect(() => window.folio.onBeforeClose(() => saveAll()), []);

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
        newWhiteboard={newWhiteboard}
        onSettings={() => setShowSettings(true)}
      />
      {opened.path ? (
        <main className="editor">
          <Whiteboard key={opened.key} path={opened.path} />
        </main>
      ) : (
        <main className="screen" data-screen="empty">
          <div>
            <h1>No whiteboard is open</h1>
            <p>Pick one from the files on the left, or start a new one.</p>
            <div className="screen-actions">
              <button className="primary" onClick={() => setNewWhiteboard(newWhiteboard + 1)}>
                New whiteboard
              </button>
            </div>
          </div>
        </main>
      )}
      <SaveProblems />
      {showSettings && <SettingsDialog vault={root} onVault={changeVault} onClose={() => setShowSettings(false)} />}
    </div>
  );
}
