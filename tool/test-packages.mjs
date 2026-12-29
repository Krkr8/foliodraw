// Installs and starts every package dist/ holds for this system.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const run = (command, args, options = {}) => {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", ...options });
  if (status !== 0) {
    console.error(`FAILED: ${command} ${args.join(" ")} (${error?.message ?? `exit ${status}`})`);
    process.exit(1);
  }
};
const smoke = (label, executable) => {
  console.log(`== ${label}`);
  run(process.execPath, ["tool/smoke.mjs", executable]);
};

if (process.platform === "win32") {
  const installed = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"), "Programs", "foliodraw");
  const before = existsSync(installed);
  run(resolve(`dist/FolioDraw-${version}-x64-setup.exe`), ["/S"]);
  smoke("Windows installer", join(installed, "FolioDraw.exe"));
  // Leave the PC as it was.
  if (!before) run(join(installed, "Uninstall FolioDraw.exe"), ["/S"]);
} else {
  smoke("AppImage", `dist/FolioDraw-${version}-x86_64.AppImage`);
  const home = mkdtempSync(join(tmpdir(), "foliodraw-home-"));
  try {
    mkdirSync(join(home, "unpacked"));
    run("tar", ["-xzf", `dist/foliodraw-${version}-linux-x64.tar.gz`, "-C", join(home, "unpacked")]);
    const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, ".local/share") };
    run(join(home, "unpacked", `foliodraw-${version}-linux-x64`, "install.sh"), [], { env });
    smoke("tar.gz", join(home, ".local/share/foliodraw/foliodraw.sh"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
console.log("All packages start.");
