import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { Account, type Safe } from "../../../src/main/sync/account";

/** Not a real cipher, but enough to see that it's used. */
const turned = (data: Uint8Array) => Buffer.from(data.map((byte) => byte ^ 0x55));
const safe = (isSafe: boolean): Safe => ({ encrypt: async (text) => (isSafe ? turned(Buffer.from(text)) : null), decrypt: async (data) => turned(data).toString() });

async function place() {
  const folder = await mkdtemp(join(tmpdir(), "foliodraw-account-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return join(folder, "google.json");
}

it("keeps the sign-in encrypted, readable only for this user", async () => {
  const file = await place();
  await new Account(file, safe(true)).save("a-secret-token");
  expect(await readFile(file, "utf8")).not.toContain("a-secret-token");
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await new Account(file, safe(true)).load()).toBe("a-secret-token");
  await new Account(file, safe(true)).forget();
  expect(await new Account(file, safe(true)).load()).toBe("");
});

it("says so if the system can't encrypt it, and still works", async () => {
  const file = await place();
  const account = new Account(file, safe(false));
  expect(await account.isSafe()).toBe(false);
  await account.save("token");
  expect(await account.load()).toBe("token");
});

it("counts as signed out if the keyring can't read it any more", async () => {
  const file = await place();
  await new Account(file, safe(true)).save("token");
  const broken: Safe = { ...safe(true), decrypt: () => Promise.reject(new Error("no key")) };
  expect(await new Account(file, broken).load()).toBe("");
});
