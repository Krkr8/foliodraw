export interface SyncStatus {
  /** "problem": it's tried again by itself. */
  state: "off" | "syncing" | "done" | "problem";
  /** What's wrong, for the user. */
  problem?: string;
  /** It only goes on after signing in to Google again. */
  needsSignIn?: true;
  /** Files from other devices that aren't in the storage yet. */
  waiting: number;
  /** Files that can't be used. They are left out until there's a good one. */
  damaged: number;
}

export type SyncWay = "folder" | "drive";

export interface SyncView {
  /** What it goes through; null when it's off. */
  way: SyncWay | null;
  /** With "folder". */
  folder?: string;
  /** This copy of FolioDraw knows how to ask Google for access. */
  canUseDrive: boolean;
  status: SyncStatus;
}

/** What turning it on would do. */
export interface SyncPreview {
  way: SyncWay;
  /** With "folder", where everything goes: the chosen folder, or one inside it. */
  folder?: string;
  /** How many documents are in the vault, how many in the storage, and how many of them are the same ones. */
  here: number;
  there: number;
  both: number;
  /** The system has nowhere safe to keep the sign-in. */
  isUnprotected?: true;
}
