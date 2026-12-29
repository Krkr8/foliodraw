import { describe, expect, it } from "vitest";
import { findUpdate, isNewer } from "../../../src/main/update/release";
import { serve } from "./server";

const assets = (version: string, leaveOut = "") =>
  [`FolioDraw-${version}-x64-setup.exe`, `FolioDraw-${version}-x86_64.AppImage`, `foliodraw-${version}-linux-x64.tar.gz`, "SHA256SUMS", "SHA256SUMS.sig"]
    .filter((name) => name !== leaveOut)
    .map((name) => ({ name, browser_download_url: `https://example.test/${name}` }));

const release = (extra: object = {}) => ({
  tag_name: "v0.10.0",
  body: "Notes",
  html_url: "https://example.test/release",
  draft: false,
  prerelease: false,
  assets: assets("0.10.0"),
  ...extra,
});
const github = (json: unknown, status = 200) => serve((_, res) => res.writeHead(status).end(JSON.stringify(json)));

describe("isNewer", () => {
  it.each([
    ["0.10.0", "0.9.0", true],
    ["1.0.0", "0.99.9", true],
    ["0.9.0", "0.10.0", false],
    ["0.1.0", "0.1.0", false],
    ["nonsense", "0.1.0", false],
  ])("%s over %s: %s", (a, b, expected) => expect(isNewer(a, b)).toBe(expected));
});

describe("findUpdate", () => {
  it("offers 0.10.0 over 0.9.0 with the right file for each package", async () => {
    const url = await github(release());
    expect(await findUpdate("0.9.0", "tar", url)).toEqual({
      version: "0.10.0",
      notes: "Notes",
      pageUrl: "https://example.test/release",
      fileName: "foliodraw-0.10.0-linux-x64.tar.gz",
      fileUrl: "https://example.test/foliodraw-0.10.0-linux-x64.tar.gz",
      sumsUrl: "https://example.test/SHA256SUMS",
      sigUrl: "https://example.test/SHA256SUMS.sig",
    });
    expect((await findUpdate("0.9.0", "appimage", url))?.fileName).toBe("FolioDraw-0.10.0-x86_64.AppImage");
    expect((await findUpdate("0.9.0", "windows", url))?.fileName).toBe("FolioDraw-0.10.0-x64-setup.exe");
  });
  it("ignores the same version", async () => expect(await findUpdate("0.10.0", "tar", await github(release()))).toBeNull());
  it("ignores drafts", async () => expect(await findUpdate("0.9.0", "tar", await github(release({ draft: true })))).toBeNull());
  it("ignores pre-releases", async () => expect(await findUpdate("0.9.0", "tar", await github(release({ prerelease: true })))).toBeNull());
  it("ignores a release without this package", async () => {
    const url = await github(release({ assets: assets("0.10.0", "foliodraw-0.10.0-linux-x64.tar.gz") }));
    expect(await findUpdate("0.9.0", "tar", url)).toBeNull();
    expect((await findUpdate("0.9.0", "manual", url))?.pageUrl).toBe("https://example.test/release");
  });
  it("finds nothing before the first release", async () => expect(await findUpdate("0.9.0", "tar", await github({}, 404))).toBeNull());
  it("reports a server problem", async () => await expect(findUpdate("0.9.0", "tar", await github({}, 500))).rejects.toThrow("500"));
});
