/** How this copy was installed, which decides the file an update needs. */
export type InstallKind = "windows" | "appimage" | "tar" | "manual";

export interface UpdateStatus {
  state: "none" | "available" | "downloading" | "restarting" | "failed";
  /** `manual` copies can't replace themselves; they open the download page. */
  kind: InstallKind;
  version?: string;
  notes?: string;
  /** 0 to 1 while downloading. */
  progress?: number;
  error?: string;
}
