// Signs a folder of release files for in-app updates:
//   UPDATE_SIGNING_KEY="$(cat key.pem)" node tool/sign-release.mjs dist
// Writes SHA256SUMS and SHA256SUMS.sig, and fails if the app wouldn't accept
// the signature, so a wrong key is noticed here and not on people's devices.
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2];
const pem = process.env.UPDATE_SIGNING_KEY;
if (!folder || !pem) {
  console.error("usage: UPDATE_SIGNING_KEY=<PEM> node tool/sign-release.mjs <folder>");
  process.exit(2);
}
const key = createPrivateKey(pem);
const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const trusted = process.env.FOLIODRAW_UPDATE_KEY || /\|\| "([^"]+)"/.exec(readFileSync("src/main/update/key.ts", "utf8"))?.[1];
if (publicKey !== trusted) {
  console.error("This isn't the key the app trusts (src/main/update/key.ts).");
  process.exit(1);
}
const names = readdirSync(folder, { withFileTypes: true })
  .filter((entry) => entry.isFile() && !entry.name.startsWith("SHA256SUMS"))
  .map((entry) => entry.name)
  .sort();
if (names.length === 0) {
  console.error("Nothing to sign.");
  process.exit(1);
}
const sums = Buffer.from(names.map((name) => `${createHash("sha256").update(readFileSync(join(folder, name))).digest("hex")}  ${name}\n`).join(""));
writeFileSync(join(folder, "SHA256SUMS"), sums);
writeFileSync(join(folder, "SHA256SUMS.sig"), sign(null, sums, key));
console.log(`Signed ${names.length} files.`);
