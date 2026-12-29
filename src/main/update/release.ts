import type { InstallKind } from "../../shared/update";

export const LATEST_RELEASE = "https://api.github.com/repos/Krkr8/foliodraw/releases/latest";

export interface Update {
  version: string;
  notes: string;
  pageUrl: string;
  fileName: string;
  fileUrl: string;
  sumsUrl: string;
  sigUrl: string;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const numbers = (version: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

export function packageName(kind: InstallKind, version: string): string {
  switch (kind) {
    case "windows":
      return `FolioDraw-${version}-x64-setup.exe`;
    case "appimage":
      return `FolioDraw-${version}-x86_64.AppImage`;
    case "tar":
      return `foliodraw-${version}-linux-x64.tar.gz`;
    case "manual":
      return "";
  }
}

/** The newest published release, if it's newer than `current` and has this copy's package. */
export async function findUpdate(
  current: string,
  kind: InstallKind,
  url = LATEST_RELEASE,
  fetch: Fetch = globalThis.fetch,
): Promise<Update | null> {
  const response = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
  if (response.status === 404) return null; // nothing published yet
  if (!response.ok) throw new Error(`The update check got ${response.status}`);
  const release = await response.json();
  if (release.draft || release.prerelease || !isNewer(release.tag_name, current)) return null;

  const version = String(release.tag_name).replace(/^v/, "");
  const fileName = packageName(kind, version);
  const urlOf = (name: string): string =>
    release.assets?.find((asset: { name: string }) => asset.name === name)?.browser_download_url ?? "";
  const update: Update = {
    version,
    notes: String(release.body ?? "").trim(),
    pageUrl: release.html_url,
    fileName,
    fileUrl: urlOf(fileName),
    sumsUrl: urlOf("SHA256SUMS"),
    sigUrl: urlOf("SHA256SUMS.sig"),
  };
  if (kind !== "manual" && !(update.fileUrl && update.sumsUrl && update.sigUrl)) return null;
  return update;
}
