import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { driveStorage } from "../../../src/main/sync/driveStorage";
import { Access } from "../../../src/main/sync/google";
import type { FakeGoogle, Fault } from "./google";
import { startGoogle } from "./startGoogle";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (content: Uint8Array | null) => content && new TextDecoder().decode(content);

async function set() {
  const google = await startGoogle();
  const waited: number[] = [];
  /** Another device, or the same one after a restart. */
  const device = (token = google.newToken()) => driveStorage(google.endpoints, new Access(google.endpoints, () => token, fetch), { fetch, wait: async (ms) => void waited.push(ms) });
  const folder = await mkdtemp(join(tmpdir(), "foliodraw-drive-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return { google, device, storage: device(), waited, folder };
}
/** Lets the first requests of a kind fail. */
const failing = (google: FakeGoogle, pattern: RegExp, ...faults: Fault[]) => {
  google.fault = ({ method, path }) => (pattern.test(`${method} ${path}`) ? faults.shift() : undefined);
};

it("keeps files that another device can read, in one folder", async () => {
  const { google, storage, device } = await set();
  await storage.write("devices/anna.json", bytes("1"));
  await storage.write("pages/d/p/anna.json", bytes("a page"));
  await storage.write("pages/d/it's \\ odd/anna.json", bytes("odd"));
  const other = device();
  expect(text(await other.read("pages/d/p/anna.json"))).toBe("a page");
  expect(text(await other.read("pages/d/it's \\ odd/anna.json"))).toBe("odd");
  expect(await other.read("pages/d/p/bert.json")).toBeNull();
  const [before] = await other.devices();
  expect(before!.id).toBe("anna");
  await storage.write("devices/anna.json", bytes("2"));
  const [after] = await other.devices();
  expect(after!.version).not.toBe(before!.version);
  expect(google.named("devices/anna.json")).toHaveLength(1);
  const [root] = google.named("FolioDraw");
  expect(google.named("devices/anna.json")[0]!.parents).toEqual([root!.id]);
  await storage.remove("pages/d/p/anna.json");
  expect(await other.read("pages/d/p/anna.json")).toBeNull();
  await storage.remove("pages/d/p/anna.json");
});

it("asks for many files at once", async () => {
  const { google, storage, device } = await set();
  const keys = Array.from({ length: 60 }, (_, i) => `pages/d/${i}/anna.json`);
  for (const key of keys) await storage.write(key, bytes(key));
  google.requests.length = 0;
  const other = device();
  expect((await Promise.all(keys.map((key) => other.read(key)))).map(text)).toEqual(keys);
  expect(google.requests.filter((request) => request === "GET /drive/v3/files").length).toBeLessThan(6);
});

it("makes no second file if the answer was lost", async () => {
  const { google, storage } = await set();
  await storage.write("devices/anna.json", bytes("1"));
  failing(google, /POST \/upload/, "answer lost", { status: 503 });
  await storage.write("pages/d/p/anna.json", bytes("a page"));
  expect(google.named("pages/d/p/anna.json").map(({ content }) => content.toString())).toEqual(["a page"]);
});

it("finds what it wrote even if Google's search doesn't yet", async () => {
  const { google, storage } = await set();
  google.lag = 1000;
  await storage.write("devices/anna.json", bytes("1"));
  await storage.write("devices/anna.json", bytes("2"));
  expect(google.named("devices/anna.json")).toHaveLength(1);
  expect((await storage.devices()).map(({ id }) => id)).toEqual(["anna"]);
  expect(text(await storage.read("devices/anna.json"))).toBe("2");
});

it("takes the newest of two files with one name, and leaves only that one when it writes", async () => {
  const { google, storage, device } = await set();
  google.lag = 1000;
  await storage.write("devices/anna.json", bytes("old"));
  await device().write("devices/anna.json", bytes("new")); // it had restarted, and the search didn't know the first
  google.lag = 0;
  for (const file of google.files.values()) file.foundFrom = 0;
  expect(google.named("devices/anna.json")).toHaveLength(2);
  const again = device();
  expect(text(await again.read("devices/anna.json"))).toBe("new");
  expect(await again.devices()).toHaveLength(1);
  await again.write("devices/anna.json", bytes("newest"));
  expect(google.named("devices/anna.json").map(({ content }) => content.toString())).toEqual(["newest"]);
});

it("waits and tries again when Google asks for it, longer each time", async () => {
  const { google, storage, waited } = await set();
  failing(google, /GET \/drive\/v3\/files\?/, { status: 403, reason: "userRateLimitExceeded" }, { status: 429, reason: "rateLimitExceeded" }, { status: 503 }, { status: 500, headers: { "Retry-After": "20" } });
  expect(await storage.read("devices/anna.json")).toBeNull();
  expect(waited).toHaveLength(4);
  expect(waited[2]!).toBeGreaterThan(waited[0]!);
  expect(waited[3]!).toBeGreaterThanOrEqual(20_000);
});

it.each<[string, Fault, string]>([
  ["there's no connection", "lost", "no connection"],
  ["the Drive is full", { status: 403, reason: "storageQuotaExceeded" }, "full"],
  ["it stays overloaded", { status: 503 }, "try"],
  ["it's refused", { status: 403, reason: "domainPolicy" }, "domainPolicy"],
])("says what's wrong if %s", async (_name, fault, message) => {
  const { google, storage } = await set();
  google.fault = ({ path }) => (path.startsWith("/token") ? undefined : fault);
  await expect(storage.write("devices/anna.json", bytes("1"))).rejects.toMatchObject({ name: "StorageProblem", message: expect.stringContaining(message) });
});

it("renews its access by itself", async () => {
  const { google, storage } = await set();
  await storage.write("devices/anna.json", bytes("1"));
  google.expire();
  expect(text(await storage.read("devices/anna.json"))).toBe("1");
  google.expire();
  google.tokens.clear();
  await expect(storage.read("devices/anna.json")).rejects.toMatchObject({ needsSignIn: true });
});

it("sends large files in parts and goes on where it stopped", async () => {
  const { google, storage, device, folder } = await set();
  const content = Buffer.alloc(20_000_000);
  for (let i = 0; i < content.length; i += 1000) content.writeUInt32LE(i, i);
  await writeFile(join(folder, "big"), content);
  const ranges: string[] = [];
  let puts = 0;
  google.fault = ({ method, headers }) => {
    if (method !== "PUT") return;
    ranges.push(headers["content-range"]!);
    return [undefined, "lost", undefined, "answer lost", { status: 503 }][puts++] as Fault | undefined;
  };
  await storage.write("assets/d/big.pdf", { path: join(folder, "big") });
  const [file] = google.named("assets/d/big.pdf");
  expect(file!.content.equals(content)).toBe(true);
  expect(ranges.filter((range) => range.startsWith("bytes 0-"))).toHaveLength(1);
  expect(ranges).toContain("bytes */20000000");
  google.fault = () => undefined;
  expect(await device().fetch("assets/d/big.pdf", join(folder, "copy"))).toBe(true);
  expect((await readFile(join(folder, "copy"))).equals(content)).toBe(true);
  expect(await device().fetch("assets/d/other.pdf", join(folder, "other"))).toBe(false);
});

it("goes on with a large download where the connection broke", async () => {
  const { google, storage, device, folder } = await set();
  const content = Buffer.alloc(3_000_000);
  for (let i = 0; i < content.length; i += 1000) content.writeUInt32LE(i, i);
  await writeFile(join(folder, "big"), content);
  await storage.write("assets/d/big.pdf", { path: join(folder, "big") });
  const ranges: (string | undefined)[] = [];
  google.fault = ({ path, headers }) => {
    if (!path.includes("alt=media")) return;
    ranges.push(headers.range);
    return ranges.length < 3 ? "half an answer" : undefined;
  };
  expect(await device().fetch("assets/d/big.pdf", join(folder, "copy"))).toBe(true);
  expect((await readFile(join(folder, "copy"))).equals(content)).toBe(true);
  expect(ranges).toEqual([undefined, "bytes=1500000-", "bytes=2250000-"]);
  google.fault = ({ path }) => (path.includes("alt=media") ? "half an answer" : undefined);
  await expect(device().fetch("assets/d/big.pdf", join(folder, "never"))).rejects.toMatchObject({ name: "StorageProblem" });
});

it("doesn't cut off a slow download, only one that stands still", async () => {
  const { google, folder } = await set();
  const slow = (parts: number, pause: number): typeof fetch => async (url, init) => {
    if (!`${url}`.includes("alt=media")) return fetch(url, init);
    const signal = init!.signal!;
    return new Response(
      new ReadableStream({
        async start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason));
          for (let i = 0; i < parts && !signal.aborted; i++) {
            await new Promise((done) => setTimeout(done, pause));
            if (!signal.aborted) controller.enqueue(new Uint8Array([i]));
          }
          if (!signal.aborted) controller.close();
        },
      }),
    );
  };
  const access = () => new Access(google.endpoints, () => google.newToken(), fetch);
  await driveStorage(google.endpoints, access(), { fetch }).write("assets/d/a.pdf", bytes("x"));
  const wait = async () => {};
  expect(await driveStorage(google.endpoints, access(), { fetch: slow(8, 30), wait, silenceMs: 100 }).fetch("assets/d/a.pdf", join(folder, "slow"))).toBe(true);
  expect(await readFile(join(folder, "slow"))).toHaveLength(8);
  await expect(driveStorage(google.endpoints, access(), { fetch: slow(1, 400), wait, silenceMs: 100 }).fetch("assets/d/a.pdf", join(folder, "still"))).rejects.toMatchObject({ name: "StorageProblem" });
});

it("starts a large file over if Google forgot the upload", async () => {
  const { google, storage, folder } = await set();
  const content = Buffer.alloc(9_000_000, 7);
  await writeFile(join(folder, "big"), content);
  failing(google, /^PUT/, { status: 404 });
  await storage.write("assets/d/big.pdf", { path: join(folder, "big") });
  expect(google.named("assets/d/big.pdf").map((file) => file.content.equals(content))).toEqual([true]);
});

it("makes its folder again if someone deleted it, and doesn't see what's in Drive's trash", async () => {
  const { google, storage, device } = await set();
  await storage.write("devices/anna.json", bytes("1"));
  for (const file of google.files.values()) file.trashed = true;
  expect(await device().devices()).toEqual([]);
  expect(await storage.devices()).toEqual([]);
  await device().write("devices/anna.json", bytes("2"));
  expect(google.named("FolioDraw")).toHaveLength(1);
});

it("doesn't count what someone else shares with the user", async () => {
  const { google, storage, device } = await set();
  await storage.write("devices/anna.json", bytes("1"));
  for (const file of google.files.values()) file.isShared = true;
  const other = device();
  expect(await other.devices()).toEqual([]);
  expect(await other.read("devices/anna.json")).toBeNull();
});

it("gives up on a large file whose parts never arrive, and tries again later", async () => {
  const { google, storage } = await set();
  let parts = 0;
  google.fault = ({ method, headers }) => (method === "PUT" && !headers["content-range"]!.includes("*") ? (parts++, "lost") : undefined);
  await expect(storage.write("assets/d/big.pdf", new Uint8Array(6_000_000))).rejects.toThrow(/no connection/);
  expect(parts).toBeLessThan(10);
});

it("stops in the middle when it's closed", async () => {
  const { google } = await set();
  const access = new Access(google.endpoints, () => google.newToken(), fetch);
  await access.get();
  google.fault = () => ({ status: 503 });
  const storage = driveStorage(google.endpoints, access, { fetch });
  const before = google.requests.length;
  const going = storage.write("devices/anna.json", bytes("1"));
  going.catch(() => {}); // it may end before anyone looks
  await expect.poll(() => google.requests.length).toBeGreaterThan(before);
  const start = Date.now();
  storage.close!();
  await expect(going).rejects.toThrow("Sync was turned off.");
  expect(Date.now() - start).toBeLessThan(500);
});

it("doesn't say that access is gone when Google is only busy", async () => {
  const { google } = await set();
  google.fault = () => ({ status: 503 });
  await expect(new Access(google.endpoints, () => google.newToken(), fetch).get()).rejects.toThrow("Google is too busy right now. FolioDraw will try again soon.");
});

it("says so if the computer's clock is the reason", async () => {
  const { google } = await set();
  const broken = () => Promise.reject(new Error("net::ERR_CERT_DATE_INVALID"));
  const storage = driveStorage(google.endpoints, new Access(google.endpoints, () => google.newToken(), fetch), { fetch: broken, wait: async () => {} });
  await expect(storage.devices()).rejects.toThrow(/date and time/);
});
