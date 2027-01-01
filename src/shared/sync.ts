export interface SyncStatus {
  /** "problem": it's tried again by itself. */
  state: "off" | "syncing" | "done" | "problem";
  /** What's wrong, for the user. */
  problem?: string;
  /** Files from other devices that aren't in the storage yet. */
  waiting: number;
  /** Files that can't be used. They are left out until there's a good one. */
  damaged: number;
}

export interface SyncView {
  /** The folder it goes through; null when it's off. */
  folder: string | null;
  status: SyncStatus;
}

/** What turning it on would do. */
export interface SyncPreview {
  /** Where everything goes: the chosen folder, or one inside it. */
  folder: string;
  /** How many documents are in the vault, how many in the folder, and how many of them are the same ones. */
  here: number;
  there: number;
  both: number;
}
