import type { UpdateStatus } from "./update";

/** Stops listening. */
export type Unsubscribe = () => void;

/** What the interface can ask of the main process, as `window.folio`. */
export interface FolioBridge {
  /** True only in the end-to-end tests. */
  isTest: boolean;
  version(): Promise<string>;
  update: {
    get(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    /** Installs and restarts, or opens the download page for `manual` copies. */
    install(): Promise<void>;
    onChange(listener: (status: UpdateStatus) => void): Unsubscribe;
  };
}

declare global {
  interface Window {
    folio: FolioBridge;
  }
}
