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
export const NewFolderIcon = icon(<><path d="M20 12.5V9a2 2 0 0 0-2-2h-6.2L10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6" /><path d="M18 16v6M15 19h6" /></>);
export const ChevronIcon = icon(<path d="m9.5 6.5 5.5 5.5-5.5 5.5" />);
