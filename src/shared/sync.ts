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
