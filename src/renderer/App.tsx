import { useCallback, useEffect, useState } from "react";
import type { TreeNode } from "../shared/types";
import { saveOpenBoard } from "./editor/openBoard";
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

function Workspace() {
  const { vault } = window.folio;
  const [root, setRoot] = useState<string | null>(); // undefined while loading
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [openPath, setOpenPath] = useState<string | null>(null);
  // Stays the same when the open document is renamed, so it doesn't start over.
  const [openKey, setOpenKey] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [newWhiteboard, setNewWhiteboard] = useState(0);

  const load = useCallback(async () => {
    const folder = await vault.root();
    if (folder) {
      const [tree, [last]] = await Promise.all([vault.tree(), vault.recent()]);
      setNodes(tree);
      setOpenPath(last && has(tree, last) ? last : null);
    }
    setRoot(folder);
  }, []);
  const refresh = useCallback(async () => setNodes(await vault.tree()), []);

  useEffect(() => void load(), []);
  useEffect(() => vault.onChange(() => void refresh()), []);
  useEffect(() => window.folio.onBeforeClose(saveOpenBoard), []);

  const open = (path: string | null) => {
    if (path === openPath) return;
    setOpenKey(openKey + 1);
    setOpenPath(path);
    void vault.opened(path);
  };

  if (root === undefined) return null;
  if (root === null) return <Welcome onReady={() => void load()} />;
  return (
    <div className="app">
      <Sidebar
        vaultName={root.split(/[\\/]/).filter(Boolean).at(-1) ?? root}
        nodes={nodes}
        openPath={openPath}
        onOpen={open}
        onChanged={refresh}
        onRelocate={(from, to) => {
          if (openPath === from || openPath?.startsWith(`${from}/`)) setOpenPath(to + openPath.slice(from.length));
        }}
        newWhiteboard={newWhiteboard}
        onSettings={() => setShowSettings(true)}
      />
      {openPath ? (
        <main className="editor">
          <Whiteboard key={openKey} path={openPath} />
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
      {showSettings && (
        <SettingsDialog
          vault={root}
          onVault={(folder) =>
            void saveOpenBoard()
              .then(() => vault.use(folder))
              .then(() => {
                setOpenKey(openKey + 1);
                return load();
              })
          }
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
