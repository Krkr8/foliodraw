/** What the interface can ask of the main process, as `window.folio`. */
export interface FolioBridge {
  /** True only in the end-to-end tests. */
  isTest: boolean;
}

declare global {
  interface Window {
    folio: FolioBridge;
  }
}
