import type { ReactNode } from "react";

/** Line icons that match Excalidraw's own. */
const icon = (shape: ReactNode) => () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {shape}
  </svg>
);

export const FilesIcon = icon(<><rect x="4" y="4.5" width="16" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>);
export const SearchIcon = icon(<><circle cx="11" cy="11" r="6" /><path d="m19.5 19.5-4.2-4.2" /></>);
export const NewWhiteboardIcon = icon(<><path d="M19 12.5V7a2.5 2.5 0 0 0-2.5-2.5h-9A2.5 2.5 0 0 0 5 7v10a2.5 2.5 0 0 0 2.5 2.5H12" /><path d="M18 16v6M15 19h6" /></>);
export const NewNotebookIcon = icon(<><path d="M19 12.5V6a1.5 1.5 0 0 0-1.5-1.5h-10A1.5 1.5 0 0 0 6 6v12a1.5 1.5 0 0 0 1.5 1.5H12" /><path d="M4 8.5h4M4 12h4M4 15.5h4" /><path d="M18 16v6M15 19h6" /></>);
export const WhiteboardIcon = icon(<><rect x="4" y="5" width="16" height="14" rx="2.5" /><path d="M8 14.5c1.5-4 3-4 4-1.5s2.5 2 4-2.5" /></>);
export const NotebookIcon = icon(<><rect x="6" y="4" width="13" height="16" rx="1.5" /><path d="M4 8.5h4M4 12h4M4 15.5h4" /></>);
export const PdfIcon = icon(<><path d="M13.5 4H7.5A1.5 1.5 0 0 0 6 5.5v13A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5v-10L13.5 4Z" /><path d="M13.5 4v4.5H18M9 12.5h6M9 16h4" /></>);
export const ImportPdfIcon = icon(<><path d="M18 11V8.5L13.5 4H7.5A1.5 1.5 0 0 0 6 5.5v13A1.5 1.5 0 0 0 7.5 20H11" /><path d="M13.5 4v4.5H18M18 14.5V21M15 18l3 3 3-3" /></>);
export const NoteIcon = icon(<><path className="note-paper" stroke="none" d="M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5v7.8L14.3 19H6.5A1.5 1.5 0 0 1 5 17.5v-11Z" /><path d="M5 6.5A1.5 1.5 0 0 1 6.5 5h11A1.5 1.5 0 0 1 19 6.5v7.8L14.3 19H6.5A1.5 1.5 0 0 1 5 17.5v-11Z" /><path d="M14.3 19v-3.2a1.5 1.5 0 0 1 1.5-1.5H19" /></>);
export const PlusIcon = icon(<path d="M12 5.5v13M5.5 12h13" />);
export const MoreIcon = icon(<path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth="2.6" />);
export const PaperIcon = icon(<><rect x="5" y="4" width="14" height="16" rx="1.5" /><path d="M9 4v16M5 9h14M5 14h14" /></>);
export const NewFolderIcon = icon(<><path d="M20 12.5V9a2 2 0 0 0-2-2h-6.2L10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6" /><path d="M18 16v6M15 19h6" /></>);
export const ChevronIcon = icon(<path d="m9.5 6.5 5.5 5.5-5.5 5.5" />);
export const EraserIcon = icon(<><path d="M9 19.5h10.5" /><path d="m13.2 5.3 5.5 5.5a1.5 1.5 0 0 1 0 2.1l-6.6 6.6H8.6l-3.8-3.8a1.5 1.5 0 0 1 0-2.1l8.4-8.3Z" /><path d="m9 9.5 6.2 6.2" /></>);
export const SettingsIcon = icon(<><path d="M4 7.5h9M17.5 7.5H20M4 16.5h2.5M11 16.5h9" /><circle cx="15.2" cy="7.5" r="2.2" /><circle cx="8.8" cy="16.5" r="2.2" /></>);
export const SyncIcon = icon(<><path d="M19.5 11A7.6 7.6 0 0 0 6 7.2L4.5 9M4.5 13A7.6 7.6 0 0 0 18 16.8l1.5-1.8" /><path d="M4.5 5v4h4M19.5 19v-4h-4" /></>);
export const HistoryIcon = icon(<><path d="M12 8v4.2l2.8 1.8" /><path d="M4.2 10.5a8 8 0 1 1 .6 5" /><path d="M4 5.5v5h5" /></>);
export const ExportIcon = icon(<><path d="M12 14.5V4.5M8.5 8 12 4.5 15.5 8" /><path d="M5 13v5a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18v-5" /></>);
