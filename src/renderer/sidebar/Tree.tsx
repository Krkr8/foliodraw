import { Fragment, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { DocumentKind, TreeNode } from "../../shared/types";
import { ChevronIcon, NotebookIcon, PdfIcon, WhiteboardIcon } from "../icons";
import { NameField } from "./NameField";

export type Editing = { type: "new"; kind: "folder" | DocumentKind; parent: string } | { type: "rename"; path: string };

interface Props {
  nodes: TreeNode[];
  openPath: string | null;
  expanded: ReadonlySet<string>;
  editing: Editing | null;
  onToggle(path: string, open: boolean): void;
  onOpen(path: string): void;
  onMenu(node: TreeNode | null, at: { x: number; y: number }): void;
  onRename(path: string): void;
  onDelete(node: TreeNode): void;
  onMove(path: string, folder: string): void;
  /** Files from outside the app were dropped on a folder. */
  onFiles(files: File[], folder: string): void;
  onName(name: string): Promise<void>;
  onCancelName(): void;
}

const ICONS: Record<DocumentKind, () => ReactNode> = { whiteboard: WhiteboardIcon, notebook: NotebookIcon, pdf: PdfIcon };
const DRAG_TYPE = "application/x-foliodraw-path";
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

interface Row {
  node: TreeNode;
  level: number;
}

function visibleRows(nodes: TreeNode[], expanded: ReadonlySet<string>, level = 0): Row[] {
  return nodes.flatMap((node) => [
    { node, level },
    ...(node.type === "folder" && expanded.has(node.path) ? visibleRows(node.children, expanded, level + 1) : []),
  ]);
}

export function Tree(props: Props) {
  const { nodes, openPath, expanded, editing } = props;
  const rows = visibleRows(nodes, expanded);
  const [focused, setFocused] = useState<string>();
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  // The row Tab stops at: the last used one, or the open document.
  const stop = [focused, openPath].find((path) => rows.some((row) => row.node.path === path)) ?? rows[0]?.node.path;
  const wasEditing = useRef(false);

  const focusRow = (path?: string) => {
    if (path === undefined) return;
    setFocused(path);
    tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  // Naming something ends back on a row, so the keyboard can go on from there.
  useEffect(() => {
    if (wasEditing.current && !editing && document.activeElement === document.body) focusRow(openPath ?? stop);
    wasEditing.current = !!editing;
  });

  const onKeyDown = (event: KeyboardEvent, { node }: Row) => {
    const index = rows.findIndex((row) => row.node.path === node.path);
    const isOpen = node.type === "folder" && expanded.has(node.path);
    switch (event.key) {
      case "ArrowDown":
        focusRow(rows[index + 1]?.node.path);
        break;
      case "ArrowUp":
        focusRow(rows[index - 1]?.node.path);
        break;
      case "Home":
        focusRow(rows[0]?.node.path);
        break;
      case "End":
        focusRow(rows.at(-1)?.node.path);
        break;
      case "ArrowRight":
        if (node.type === "folder" && !isOpen) props.onToggle(node.path, true);
        else if (isOpen) focusRow(rows[index + 1]?.node.path);
        break;
      case "ArrowLeft":
        if (isOpen) props.onToggle(node.path, false);
        else focusRow(parentOf(node.path) || undefined);
        break;
      case "Enter":
      case " ":
        activate(node);
        break;
      case "F2":
        props.onRename(node.path);
        break;
      case "Delete":
        props.onDelete(node);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const activate = (node: TreeNode) => {
    setFocused(node.path);
    if (node.type === "folder") props.onToggle(node.path, !expanded.has(node.path));
    else props.onOpen(node.path);
  };

  const drop = (folder: string) => ({
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.some((type) => type === DRAG_TYPE || type === "Files")) return;
      event.preventDefault();
      event.stopPropagation();
      setDropFolder(folder);
    },
    onDrop: (event: DragEvent) => {
      const path = event.dataTransfer.getData(DRAG_TYPE);
      const files = [...event.dataTransfer.files];
      setDropFolder(null);
      if (!path && !files.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (path) props.onMove(path, folder);
      else props.onFiles(files, folder);
    },
  });

  const newField = (parent: string, level: number): ReactNode =>
    editing?.type === "new" && editing.parent === parent && <NameField initial="" level={level} onSave={props.onName} onCancel={props.onCancelName} />;

  return (
    <div
      ref={tree}
      className={`tree ${dropFolder === "" ? "tree-drop" : ""}`}
      role="tree"
      aria-label="Files"
      {...drop("")}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setDropFolder(null)}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onMenu(null, { x: event.clientX, y: event.clientY });
      }}
    >
      {newField("", 0)}
      {rows.map((row) => {
        const { node, level } = row;
        const isFolder = node.type === "folder";
        const Icon = isFolder ? ChevronIcon : ICONS[node.kind] ?? WhiteboardIcon;
        if (editing?.type === "rename" && editing.path === node.path)
          return <NameField key={node.path} initial={node.name} level={level} onSave={props.onName} onCancel={props.onCancelName} />;
        return (
          <Fragment key={node.path}>
            <div
              className={`tree-row ${dropFolder === node.path ? "tree-drop" : ""}`}
              role="treeitem"
              aria-label={node.name}
              aria-level={level + 1}
              aria-expanded={isFolder ? expanded.has(node.path) : undefined}
              aria-selected={node.path === openPath}
              data-path={node.path}
              tabIndex={node.path === stop ? 0 : -1}
              title={node.name}
              style={{ paddingInlineStart: 12 + level * 16 }}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, node.path);
                event.dataTransfer.effectAllowed = "move";
              }}
              {...drop(isFolder ? node.path : parentOf(node.path))}
              onClick={() => activate(node)}
              onFocus={() => setFocused(node.path)}
              onKeyDown={(event) => onKeyDown(event, row)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onMenu(node, { x: event.clientX, y: event.clientY });
              }}
            >
              <span className="tree-icon"><Icon /></span>
              <bdi>{node.name}</bdi>
            </div>
            {newField(node.path, level + 1)}
          </Fragment>
        );
      })}
    </div>
  );
}
