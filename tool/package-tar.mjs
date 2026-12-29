// Part of tool/dist.mjs: packs linux-unpacked as foliodraw-<version>-linux-x64.tar.gz:
//   foliodraw-<version>-linux-x64/{install.sh,bundle/}
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { FOLIODRAW_VERSION: version, FOLIODRAW_DIST: dist } = process.env; // from tool/dist.mjs
const name = `foliodraw-${version}-linux-x64`;
const work = join(dist, "tar");
const root = join(work, name);
rmSync(work, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
cpSync(join(dist, "linux-unpacked"), join(root, "bundle"), { recursive: true, verbatimSymlinks: true });
writeFileSync(join(root, "bundle/resources/install-kind"), "tar");
copyFileSync("build/icon.png", join(root, "bundle/icon.png"));
copyFileSync("tool/foliodraw.sh", join(root, "bundle/foliodraw.sh"));
copyFileSync("tool/install.sh", join(root, "install.sh"));
chmodSync(join(root, "bundle/foliodraw.sh"), 0o755);
chmodSync(join(root, "install.sh"), 0o755);
const tar = spawnSync("tar", ["-czf", join(dist, `${name}.tar.gz`), "-C", work, "--owner=0", "--group=0", name], { stdio: "inherit" });
rmSync(work, { recursive: true, force: true });
process.exit(tar.status ?? 1);
