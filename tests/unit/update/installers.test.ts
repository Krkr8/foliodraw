import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadTo, installAppImage, installTar } from "../../../src/main/update/installers";
import { serve } from "./server";

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), "foliodraw-install-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("downloadTo", () => {
  it("saves the file and reports progress", async () => {
    const url = await serve((_, res) => res.writeHead(200, { "content-length": "4" }).end("data"));
    const seen: number[] = [];
    await downloadTo(url, join(dir, "file"), (part) => seen.push(part));
    expect(await readFile(join(dir, "file"), "utf8")).toBe("data");
    expect(seen.at(-1)).toBe(1);
  });
  it("leaves nothing behind when the download is cut off", async () => {
    const url = await serve((_, res) => {
      res.writeHead(200, { "content-length": "1000" });
      res.write("part", () => res.destroy());
    });
    await expect(downloadTo(url, join(dir, "file"))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
  it("reports a missing file", async () => {
    const url = await serve((_, res) => res.writeHead(404).end());
    await expect(downloadTo(url, join(dir, "file"))).rejects.toThrow("404");
  });
});

describe.skipIf(process.platform === "win32")("installTar", () => {
  const installDir = () => join(dir, "app");
  const version = () => readFile(join(installDir(), "version"), "utf8");
  const archive = async () => {
    const bundle = join(dir, "src/foliodraw-0.2.0-linux-x64/bundle");
    await mkdir(bundle, { recursive: true });
    await writeFile(join(bundle, "foliodraw"), "program".repeat(10_000));
    await writeFile(join(bundle, "version"), "new");
    execFileSync("tar", ["-czf", join(dir, "update.tar.gz"), "-C", join(dir, "src"), "foliodraw-0.2.0-linux-x64"]);
    return join(dir, "update.tar.gz");
  };
  beforeEach(async () => {
    await mkdir(installDir());
    await writeFile(join(installDir(), "version"), "old");
  });

  it("swaps the program folder and cleans up", async () => {
    await installTar(await archive(), installDir());
    expect(await version()).toBe("new");
    expect((await readdir(dir)).filter((name) => name.startsWith("app"))).toEqual(["app"]);
  });
  it("still counts as updated when the old folder can't be deleted", async () => {
    const locked = join(installDir(), "locked");
    await mkdir(locked);
    await writeFile(join(locked, "file"), "x");
    await chmod(locked, 0o500);
    await installTar(await archive(), installDir());
    expect(await version()).toBe("new");
    await chmod(join(`${installDir()}.old`, "locked"), 0o700);
  });
  it("keeps the old version when the archive is cut off", async () => {
    const file = await archive();
    const bytes = await readFile(file);
    await writeFile(file, bytes.subarray(0, bytes.length / 2));
    await expect(installTar(file, installDir())).rejects.toThrow();
    expect(await version()).toBe("old");
  });
  it("keeps the old version when the archive holds something else", async () => {
    execFileSync("tar", ["-czf", join(dir, "other.tar.gz"), "-C", installDir(), "version"]);
    await expect(installTar(join(dir, "other.tar.gz"), installDir())).rejects.toThrow();
    expect(await version()).toBe("old");
  });
});

describe.skipIf(process.platform === "win32")("installAppImage", () => {
  it("replaces the file and keeps it runnable", async () => {
    const [file, target] = [join(dir, "new"), join(dir, "FolioDraw.AppImage")];
    await writeFile(file, "new");
    await writeFile(target, "old");
    await chmod(file, 0o600);
    await installAppImage(file, target);
    expect(await readFile(target, "utf8")).toBe("new");
    expect((await stat(target)).mode & 0o111).toBe(0o111);
  });
  it("keeps the old file when replacing fails", async () => {
    const target = join(dir, "FolioDraw.AppImage");
    await writeFile(target, "old");
    await expect(installAppImage(join(dir, "missing"), target)).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe("old");
  });
});
