import { dirname } from "node:path/posix";
import type { InstallKind } from "../../shared/update";

/** How this copy was installed on Linux, and whether it can replace itself. */
export function linuxKind({
  execPath,
  env,
  installKind,
  writable,
}: {
  execPath: string;
  env: NodeJS.ProcessEnv;
  /** What `install.sh`'s package says about itself. */
  installKind: string | null;
  writable(path: string): boolean;
}): InstallKind {
  const folder = dirname(execPath);
  if (installKind === "tar") return writable(dirname(folder)) ? "tar" : "manual";
  // Programs started from another AppImage, a terminal for example, inherit its variables.
  const { APPIMAGE, APPDIR } = env;
  if (APPIMAGE && APPDIR && execPath.startsWith(`${APPDIR}/`)) return writable(dirname(APPIMAGE)) && writable(APPIMAGE) ? "appimage" : "manual";
  return "manual";
}
