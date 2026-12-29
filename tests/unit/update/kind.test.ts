import { expect, it } from "vitest";
import { linuxKind } from "../../../src/main/update/kind";

const all = () => true;

it("knows the AppImage it runs from", () => {
  expect(linuxKind({ execPath: "/tmp/.mount_Folio1/foliodraw", env: { APPIMAGE: "/home/me/FolioDraw.AppImage", APPDIR: "/tmp/.mount_Folio1" }, installKind: null, writable: all })).toBe("appimage");
  expect(linuxKind({ execPath: "/tmp/.mount_Folio1/foliodraw", env: { APPIMAGE: "/opt/FolioDraw.AppImage", APPDIR: "/tmp/.mount_Folio1" }, installKind: null, writable: () => false })).toBe("manual");
});

it("isn't fooled by another AppImage it was started from", () => {
  const env = { APPIMAGE: "/home/me/Terminal.AppImage", APPDIR: "/tmp/.mount_Term" };
  expect(linuxKind({ execPath: "/home/me/.local/share/foliodraw/foliodraw", env, installKind: "tar", writable: all })).toBe("tar");
  expect(linuxKind({ execPath: "/opt/foliodraw/foliodraw", env, installKind: null, writable: all })).toBe("manual");
  expect(linuxKind({ execPath: "/tmp/.mount_Terminal/foliodraw", env, installKind: null, writable: all })).toBe("manual");
});
