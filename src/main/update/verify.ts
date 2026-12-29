import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/** The download isn't what the release key signed. Nothing gets installed. */
export class UpdateRejected extends Error {
  override name = "UpdateRejected";
}

/** Checks the signature on SHA256SUMS and returns its file names and sums. */
export function verifySums(sums: Buffer, sig: Buffer, publicKeyBase64: string): Map<string, string> {
  // An Ed25519 key in DER form is this fixed prefix and the 32 raw bytes.
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKeyBase64, "base64")]);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  if (!verify(null, sums, key, sig)) throw new UpdateRejected("The release's signature is wrong");
  const files = new Map<string, string>();
  for (const line of sums.toString("utf8").split("\n")) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (match) files.set(match[2]!, match[1]!);
  }
  return files;
}

export async function verifyFile(path: string, sha256: string): Promise<void> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  if (hash.digest("hex") !== sha256) throw new UpdateRejected("The downloaded file is damaged or was changed");
}
