import { createHash, generateKeyPairSync, sign as signWith } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { UpdateRejected, verifyFile, verifySums } from "../../../src/main/update/verify";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const sign = (data: Buffer) => signWith(null, data, privateKey);
const shaOfA = createHash("sha256").update("a").digest("hex");
const sums = Buffer.from(`${shaOfA}  a.bin\n${"0".repeat(64)} *b.bin\n`);

it("accepts sums signed with the key", () => {
  const files = verifySums(sums, sign(sums), pub);
  expect(files.get("a.bin")).toBe(shaOfA);
  expect(files.get("b.bin")).toBe("0".repeat(64));
});
it("rejects changed sums", () => {
  const changed = Buffer.from(sums.toString().replace(shaOfA, "1".repeat(64)));
  expect(() => verifySums(changed, sign(sums), pub)).toThrow(UpdateRejected);
});
it("rejects another key's signature", () => {
  const other = generateKeyPairSync("ed25519").privateKey;
  expect(() => verifySums(sums, signWith(null, sums, other), pub)).toThrow(UpdateRejected);
});
it("rejects a broken signature file", () => expect(() => verifySums(sums, Buffer.from("no"), pub)).toThrow(UpdateRejected));
it("checks a file against its sum", async () => {
  const dir = await mkdtemp(join(tmpdir(), "foliodraw-verify-"));
  onTestFinished(() => rm(dir, { recursive: true }));
  const file = join(dir, "a.bin");
  await writeFile(file, "a");
  await expect(verifyFile(file, shaOfA)).resolves.toBeUndefined();
  await writeFile(file, "changed");
  await expect(verifyFile(file, shaOfA)).rejects.toThrow(UpdateRejected);
});
