/** What the user can change in the settings dialog. */
export interface Settings {
  checkForUpdates: boolean;
}

export const DEFAULT_SETTINGS: Settings = { checkForUpdates: true };
