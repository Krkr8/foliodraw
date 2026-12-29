// Proves a real update: builds two versions with a throwaway key, installs the
// older one, serves the newer one locally, presses "Update and restart", and
// waits for the newer one to come back. Uses every package of this system.
import { _electron } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runHidden } from "./hidden.mjs";

const [OLD, NEW] = ["0.0.1", "0.0.2"];
const windows = process.platform === "win32";
const work = resolve("dist/update-test");
const sh = (command, args, options = {}) => {
  const { status, error } = spawnSync(command, args, { stdio: ["ignore", "ignore", "inherit"], ...options });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")}: ${error?.message ?? `exit ${status}`}`);
};

if (!process.argv.includes("--run")) {
  rmSync(work, { recursive: true, force: true });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    ...process.env,
    FOLIODRAW_UPDATE_KEY: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    UPDATE_SIGNING_KEY: privateKey.export({ format: "pem", type: "pkcs8" }),
  };
  console.log(`Building ${OLD} and ${NEW}…`);
  sh("npm", ["run", "-s", "build"], { env, shell: windows });
  const packed = await Promise.all(
    [OLD, NEW].map((version) => {
      const options = { ...env, FOLIODRAW_SKIP_BUILD: "1", FOLIODRAW_VERSION: version, FOLIODRAW_DIST: join(work, version) };
      const child = spawn(process.execPath, ["tool/dist.mjs"], { stdio: ["ignore", "ignore", "inherit"], env: options });
      return new Promise((done) => child.on("exit", done));
    }),
  );
  if (packed.some((code) => code !== 0)) process.exit(1);
  sh(process.execPath, ["tool/sign-release.mjs", join(work, NEW)], { env });
  const code = runHidden(process.execPath, [fileURLToPath(import.meta.url), "--run"]);
  spawnSync("npm", ["run", "-s", "build"], { stdio: "ignore", shell: windows }); // out/ gets the real key back
  process.exit(code);
}

const server = createServer((req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`;
  if (req.url === "/latest") {
    const files = readdirSync(join(work, NEW)).filter((name) => statSync(join(work, NEW, name)).isFile());
    res.end(JSON.stringify({ tag_name: `v${NEW}`, body: "Test", html_url: base, assets: files.map((name) => ({ name, browser_download_url: `${base}/${name}` })) }));
    return;
  }
  const file = join(work, NEW, decodeURIComponent(req.url.slice(1)));
  res.writeHead(200, { "content-length": statSync(file).size });
  createReadStream(file).pipe(res);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The version and process id of a FolioDraw running from this file (Windows). */
function runningFrom(executable) {
  const script = `Get-Process FolioDraw -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${executable}' } | Sort-Object StartTime | Select-Object -First 1 | ForEach-Object { "$($_.MainModule.FileVersionInfo.ProductVersion) $($_.Id)" }`;
  const { stdout } = spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
  return stdout.trim() ? stdout.trim().split(" ") : [];
}

/** The download and electron-builder's copy of the installer are over 100 MB each. */
async function noLeftovers() {
  const left = () => [join(tmpdir(), "foliodraw-update"), join(process.env.LOCALAPPDATA, "foliodraw-updater")].filter((path) => existsSync(path));
  const deadline = Date.now() + 45_000; // the app cleans up 15 seconds after its start
  while (left().length && Date.now() < deadline) await new Promise((done) => setTimeout(done, 500));
  if (left().length) throw new Error(`left behind: ${left().join(", ")}`);
}

async function update(label, executable, env = {}) {
  const data = mkdtempSync(join(tmpdir(), "foliodraw-update-"));
  mkdirSync(join(data, "vault"));
  writeFileSync(join(data, "settings.json"), JSON.stringify({ vault: join(data, "vault") }));
  // On Windows the installer starts the new version through Explorer, without
  // this test's environment, so it can't write into the test's folder.
  const running = windows
    ? () => runningFrom(executable)
    : () => (existsSync(join(data, "running.txt")) ? readFileSync(join(data, "running.txt"), "utf8").split(" ") : []);
  try {
    const app = await _electron.launch({
      executablePath: executable,
      env: { ...process.env, ...env, FOLIODRAW_TEST: "1", FOLIODRAW_USER_DATA: data, FOLIODRAW_UPDATE_URL: `http://127.0.0.1:${server.address().port}/latest` },
    });
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "Update and restart" }).click({ timeout: 30_000 });
    let problem = "";
    page.getByText("couldn't be installed").textContent({ timeout: 240_000 }).then((text) => (problem = text), () => {});
    const deadline = Date.now() + (windows ? 240_000 : 90_000); // virus scanners take their time with new programs
    while (Date.now() < deadline) {
      const [version, pid] = running();
      if (version === NEW && alive(Number(pid))) {
        await new Promise((done) => setTimeout(done, 1500)); // still up a moment later?
        if (!alive(Number(pid))) throw new Error(`${NEW} started and stopped again`);
        if (windows) await noLeftovers();
        console.log(`OK: ${label} updated ${OLD} to ${NEW}`);
        return;
      }
      if (problem) throw new Error(problem);
      await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error(`${NEW} never came back (last seen: ${running().join(" ") || "nothing"})`);
  } finally {
    const [, pid] = running();
    if (pid && alive(Number(pid))) process.kill(Number(pid));
    if (windows) spawnSync("taskkill", ["/F", "/IM", "FolioDraw.exe"], { stdio: "ignore" });
    await new Promise((done) => setTimeout(done, 500));
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

try {
  if (windows) {
    const installed = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"), "Programs", "foliodraw");
    if (existsSync(installed)) throw new Error("FolioDraw is already installed here; this test would replace it.");
    // The updated copy starts with the real data folder; leave no trace of it.
    const realData = join(process.env.APPDATA, "foliodraw");
    if (existsSync(realData)) throw new Error(`${realData} exists; this test would use it.`);
    sh(join(work, OLD, `FolioDraw-${OLD}-x64-setup.exe`), ["/S"]);
    try {
      await update("Windows installer", join(installed, "FolioDraw.exe"));
    } finally {
      sh(join(installed, "Uninstall FolioDraw.exe"), ["/S"]);
      rmSync(realData, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
  } else {
    const home = mkdtempSync(join(tmpdir(), "foliodraw-home-"));
    try {
      const appImage = join(home, "FolioDraw.AppImage");
      copyFileSync(join(work, OLD, `FolioDraw-${OLD}-x86_64.AppImage`), appImage);
      await update("AppImage", appImage);
      mkdirSync(join(home, "unpacked"));
      sh("tar", ["-xzf", join(work, OLD, `foliodraw-${OLD}-linux-x64.tar.gz`), "-C", join(home, "unpacked")]);
      sh(join(home, "unpacked", `foliodraw-${OLD}-linux-x64`, "install.sh"), [], { env: { ...process.env, HOME: home, XDG_DATA_HOME: join(home, "share") } });
      await update("tar.gz", join(home, "share/foliodraw/foliodraw.sh"));
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 1;
}
server.closeAllConnections();
server.close();
