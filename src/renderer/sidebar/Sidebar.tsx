import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DocumentKind, FolderNode, TreeNode } from "../../shared/types";
import { Dialog } from "../Dialog";
import { dropSessions, saveAll } from "../editor/sessions";
import { FilesIcon, ImportPdfIcon, NewFolderIcon, NewNotebookIcon, NewWhiteboardIcon, SearchIcon, SettingsIcon, SyncIcon } from "../icons";
import { importPdf, isPdf } from "../pdf/importPdf";
import { finishFirst } from "../running";
import { useStored } from "../stored";
import { describe, useSync } from "../sync/useSync";
import { Menu, type MenuEntry } from "./Menu";
import { Picker } from "./Picker";
import { Tree, type Editing } from "./Tree";
import "./sidebar.css";

/** A PDF is imported, the others are made. */
export interface Wanted {
  kind: DocumentKind;
  times: number;
}

interface Props {
  vaultName: string;
  nodes: TreeNode[];
  openPath: string | null;
  /** Changes whenever another document opens. */
  openKey(): number;
  onOpen(path: string | null): void;
  /** The items changed; loads them again. */
  onChanged(): Promise<void>;
  /** Moves or renames; follows the open document. */
  onRelocate(from: string, to: string): void;
  /** Set when something outside asks for a new document; `times` goes up with each. */
  wanted: Wanted | null;
  onSettings(): void;
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const all = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((node) => [node, ...(node.type === "folder" ? all(node.children) : [])]);

export function Sidebar({ vaultName, nodes, openPath, openKey, onOpen, onChanged, onRelocate, wanted, onSettings }: Props) {
  const { vault } = window.folio;
  const [shown, setShown] = useStored("sidebar", true);
  const [open, setOpen] = useStored<string[]>("expanded", []);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<{ node: TreeNode | null; at: { x: number; y: number } } | null>(null);
  const [deleting, setDeleting] = useState<TreeNode | null>(null);
  const [picker, setPicker] = useState<{ type: "open"; recent: string[] } | { type: "move"; node: TreeNode } | null>(null);
  const [problem, setProblem] = useState("");
  const [importing, setImporting] = useState("");
  const chooser = useRef<HTMLInputElement>(null);
  const importInto = useRef("");

  const sync = useSync();

  const everything = all(nodes);
  const expand = (path: string) => {
    const parents: string[] = [];
    for (let folder = path; folder; folder = parentOf(folder)) parents.push(folder);
    setOpen([...new Set([...open, ...parents])]);
  };
  const attempt = async (action: () => Promise<unknown>) => {
    try {
      setProblem("");
      await action();
    } catch (error) {
      setProblem((error as Error).message);
    }
    await onChanged();
  };

  const choosePdfs = (folder: string) => {
    importInto.current = folder;
    chooser.current!.click();
  };
  /** Makes a document from each file and opens the first one. */
  const importFiles = async (files: File[], folder: string) => {
    if (!files.length || importing) return;
    const before = openKey();
    const problems: string[] = [];
    let first: string | undefined;
    for (const file of files) {
      setImporting(file.name);
      try {
        const path = await importPdf(file, folder);
        first ??= path;
      } catch (error) {
        problems.push(`${file.name}: ${(error as Error).message}`);
      }
    }
    setImporting("");
    await onChanged();
    setProblem(problems.join("\n"));
    if (folder) expand(folder);
    // Opening something else in the meantime means that one.
    if (first && openKey() === before) onOpen(first);
  };

  // A PDF dropped beside the files goes next to the open document. Excalidraw would only say that it can't use it.
  useEffect(() => {
    const isOurs = (event: DragEvent) => !(event.target as Element).closest?.(".tree, dialog") && event.dataTransfer?.types.includes("Files");
    const over = (event: DragEvent) => {
      if (isOurs(event) && !(event.target as Element).closest(".excalidraw")) event.preventDefault();
    };
    const dropped = (event: DragEvent) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (!isOurs(event) || !files.some(isPdf)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void finishFirst(importFiles(files, parentOf(openPath ?? "")));
    };
    addEventListener("dragover", over);
    addEventListener("drop", dropped, true);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("drop", dropped, true);
    };
  });

  const startNew = (kind: "folder" | DocumentKind, parent = "") => {
    setShown(true);
    if (parent) expand(parent);
    setEditing({ type: "new", kind, parent });
  };
  const quickOpen = async () => setPicker({ type: "open", recent: await vault.recent() });

  useEffect(() => {
    if (wanted?.kind === "pdf") choosePdfs("");
    else if (wanted) startNew(wanted.kind);
  }, [wanted]);

  // The open document is always visible in the tree.
  useEffect(() => {
    if (openPath && parentOf(openPath)) expand(parentOf(openPath));
  }, [openPath]);

  // A layout effect: shortcuts work from the moment the sidebar can be seen.
  useLayoutEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("dialog[open]")) return;
      if (event.code === "KeyN") startNew(event.shiftKey ? "notebook" : "whiteboard");
      else if (event.code === "KeyP" && !event.shiftKey) void quickOpen();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    addEventListener("keydown", shortcuts, true);
    return () => removeEventListener("keydown", shortcuts, true);
  });

  const saveName = async (name: string) => {
    if (!editing) return;
    if (editing.type === "rename") {
      await saveAll(editing.path);
      const to = await vault.rename(editing.path, name);
      setOpen(open.map((path) => (path === editing.path || path.startsWith(`${editing.path}/`) ? to + path.slice(editing.path.length) : path)));
      onRelocate(editing.path, to);
      await onChanged();
    } else if (editing.kind === "folder") {
      await vault.createFolder(editing.parent, name);
      await onChanged();
    } else {
      const before = openKey();
      const path = await vault.createDocument(editing.parent, name, editing.kind);
      await onChanged();
      // Leaving the name by picking another document means that one.
      if (openKey() === before) onOpen(path);
    }
    setEditing(null);
  };

  const move = (path: string, folder: string) =>
    attempt(async () => {
      await saveAll(path);
      const to = await vault.move(path, folder);
      onRelocate(path, to);
      if (folder) expand(folder);
    });

  const entries = (node: TreeNode | null): MenuEntry[] => {
    const inFolder = node?.type === "folder" ? node.path : node ? parentOf(node.path) : "";
    return [
      { label: "New whiteboard", action: () => startNew("whiteboard", inFolder) },
      { label: "New notebook", action: () => startNew("notebook", inFolder) },
      { label: "New folder", action: () => startNew("folder", inFolder) },
      { label: "Import PDF…", action: () => choosePdfs(inFolder) },
      ...(node
        ? [
            { label: "Rename", action: () => setEditing({ type: "rename", path: node.path }) },
            { label: "Move to…", action: () => setPicker({ type: "move", node }) },
            { label: "Delete", danger: true, action: () => setDeleting(node) },
          ]
        : []),
    ];
  };

  const openItems = (recent: string[]) => {
    const documents = everything.filter((node) => node.type === "document");
    const opened = recent.flatMap((path) => documents.filter((node) => node.path === path));
    const others = documents.filter((node) => !opened.includes(node)).sort((a, b) => b.modified - a.modified);
    return [...opened, ...others].map((node) => ({ name: node.name, path: node.path, place: parentOf(node.path) }));
  };
  const folderItems = (node: TreeNode) => [
    { name: "Top level", path: "" },
    ...everything
      .filter((folder): folder is FolderNode => folder.type === "folder" && folder.path !== node.path && !folder.path.startsWith(`${node.path}/`))
      .map((folder) => ({ name: folder.name, path: folder.path, place: parentOf(folder.path) })),
  ];

  return (
    // Keys pressed here must not reach the drawing.
    <nav className="sidebar" aria-label="Files" onKeyDown={(event) => event.stopPropagation()}>
      <div className="rail">
        <button aria-label={shown ? "Hide files" : "Show files"} title={shown ? "Hide files" : "Show files"} aria-pressed={shown} onClick={() => setShown(!shown)}>
          <FilesIcon />
        </button>
        <button aria-label="Open quickly" title="Open quickly (Ctrl+P)" onClick={() => void quickOpen()}>
          <SearchIcon />
        </button>
        <button aria-label="Import PDF" title="Import PDF…" onClick={() => choosePdfs("")}>
          <ImportPdfIcon />
        </button>
        {sync.folder && (
          <button className="sync-sign" data-state={sync.status.state} aria-label={`Sync: ${describe(sync.status)}`} title={`Sync: ${describe(sync.status)}`} onClick={onSettings}>
            <SyncIcon />
          </button>
        )}
        <button className="rail-end" aria-label="Settings" title="Settings" onClick={onSettings}>
          <SettingsIcon />
        </button>
      </div>
      {shown && (
        <div className="files">
          <header>
            <strong title={vaultName}>
              <bdi>{vaultName}</bdi>
            </strong>
            <button aria-label="New whiteboard" title="New whiteboard (Ctrl+N)" onClick={() => startNew("whiteboard")}>
              <NewWhiteboardIcon />
            </button>
            <button aria-label="New notebook" title="New notebook (Ctrl+Shift+N)" onClick={() => startNew("notebook")}>
              <NewNotebookIcon />
            </button>
            <button aria-label="New folder" title="New folder" onClick={() => startNew("folder")}>
              <NewFolderIcon />
            </button>
          </header>
          {importing && (
            <p className="files-note" role="status" aria-label="Importing">
              Importing <bdi>{importing}</bdi>…
            </p>
          )}
          {problem && (
            <p className="files-problem" role="alert">
              {problem}
            </p>
          )}
          <Tree
            nodes={nodes}
            openPath={openPath}
            expanded={new Set(open)}
            editing={editing}
            onToggle={(path, isOpen) => setOpen(isOpen ? [...open, path] : open.filter((other) => other !== path))}
            onOpen={onOpen}
            onMenu={(node, at) => setMenu({ node, at })}
            onRename={(path) => setEditing({ type: "rename", path })}
            onDelete={setDeleting}
            onMove={(path, folder) => void move(path, folder)}
            onFiles={(files, folder) => void finishFirst(importFiles(files, folder))}
            onName={saveName}
            onCancelName={() => setEditing(null)}
          />
        </div>
      )}
      <input
        ref={chooser}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        hidden
        onChange={(event) => {
          const files = [...event.target.files!];
          event.target.value = ""; // choosing the same file again is a change, too
          void finishFirst(importFiles(files, importInto.current));
        }}
      />
      {menu && <Menu at={menu.at} entries={entries(menu.node)} onClose={() => setMenu(null)} />}
      {picker?.type === "open" && <Picker label="Open quickly" items={openItems(picker.recent)} limit={10} onPick={onOpen} onClose={() => setPicker(null)} />}
      {picker?.type === "move" && (
        <Picker label={`Move ${picker.node.name} to`} items={folderItems(picker.node)} limit={Infinity} onPick={(folder) => void move(picker.node.path, folder)} onClose={() => setPicker(null)} />
      )}
      {deleting && (
        <Dialog label="Delete" onClose={() => setDeleting(null)}>
          <h2>
            Delete <bdi>{deleting.name}</bdi>?
          </h2>
          <p>
            {deleting.type === "folder" ? "The folder and everything in it move" : "It moves"} to the trash folder inside your vault (.foliodraw/trash).
          </p>
          <div className="dialog-actions">
            <button onClick={() => setDeleting(null)}>Cancel</button>
            <button
              className="danger"
              autoFocus
              onClick={() => {
                const { path } = deleting;
                setDeleting(null);
                void attempt(async () => {
                  await saveAll(path).catch(() => {}); // it goes away either way
                  if (openPath === path || openPath?.startsWith(`${path}/`)) onOpen(null);
                  await vault.trash(path);
                  dropSessions(path);
                });
              }}
            >
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </nav>
  );
}
