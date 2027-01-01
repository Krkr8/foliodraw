import { randomUUID } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isId } from "../vault/ids";
import { connectionProblem, NO_CONNECTION, type Access, type Fetch, type GoogleEndpoints } from "./google";
import { StorageProblem, type Storage } from "./storage";

const FOLDER = "FolioDraw";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
/** Up to this size a file goes up in one request, as Google recommends. */
const SMALL = 5_000_000;
/** Google wants multiples of 256 KB. One of these is in memory at a time. */
const PART = 8 * 1024 * 1024;
const NAMES_AT_ONCE = 25;
const IDS_AT_ONCE = 100;
const TRIES = 6;
const MOST_WAIT_MS = 32_000;
/** Without any answer for this long, the connection is taken for lost. */
const SILENCE_MS = 60_000;

const files = "/drive/v3/files";
const upload = "/upload/drive/v3/files";

interface Found {
  id: string;
  name: string;
  modifiedTime: string;
  createdTime: string;
  md5Checksum?: string;
}
interface Request {
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: BodyInit;
  /** Other answers than a success that mean something here. */
  accept?: readonly number[];
  signal?: AbortSignal;
}

const quoted = (text: string) => `'${text.replace(/[\\']/g, "\\$&")}'`;
const isKind = (kind: string) => `appProperties has { key='kind' and value='${kind}' }`;
const newestFirst = (a: Found, b: Found) => (a.modifiedTime !== b.modifiedTime ? (a.modifiedTime < b.modifiedTime ? 1 : -1) : a.id < b.id ? -1 : 1);

/**
 * A folder "FolioDraw" in the user's Drive. Each file's name is its key. Two
 * files can have the same name there: then the newest counts.
 */
export function driveStorage(google: GoogleEndpoints, access: Access, { fetch, wait, silenceMs = SILENCE_MS }: { fetch: Fetch; wait?: (ms: number) => Promise<unknown>; silenceMs?: number }): Storage {
  const closed = new AbortController();
  const check = () => {
    if (closed.signal.aborted) throw new StorageProblem("Sync was turned off.");
  };
  const pause = async (ms: number) => {
    await (wait ? wait(ms) : sleep(ms, undefined, { signal: closed.signal }).catch(() => {}));
    check();
  };
  /** What this device wrote, by key. A search can take a while to find it. */
  const own = new Map<string, string>();
  let folder: Promise<string> | null = null;
  let spareIds: string[] = [];
  let fetchingIds: Promise<void> | null = null;

  /** One request, again after a while if Google is busy or the connection breaks. */
  async function call(method: string, url: string, { query, headers, body, accept = [], signal }: Request = {}): Promise<Response> {
    const target = `${url.startsWith("/") ? google.api : ""}${url}${query ? `?${new URLSearchParams(query)}` : ""}`;
    let problem = new StorageProblem(NO_CONNECTION);
    let isRenewed = false;
    for (let tries = 0; tries < TRIES; tries++) {
      const token = await access.get();
      check();
      let response: Response;
      let waitMs = Math.min(MOST_WAIT_MS, 1000 * 2 ** tries) + Math.random() * 1000;
      try {
        response = await fetch(target, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, ...(body !== undefined && { body }), signal: AbortSignal.any([closed.signal, signal ?? AbortSignal.timeout(method === "GET" ? silenceMs : 5 * silenceMs)]) });
      } catch (error) {
        check();
        problem = connectionProblem(error);
        if (tries >= 2) break; // most likely the computer is offline, and it's tried again soon
        await pause(waitMs);
        continue;
      }
      if (response.ok || accept.includes(response.status)) return response;
      const { status } = response;
      if (status === 401 && !isRenewed) {
        isRenewed = true;
        await access.renew();
        continue;
      }
      const reason: string = (await response.json().catch(() => null))?.error?.errors?.[0]?.reason ?? `${status}`;
      if (reason === "storageQuotaExceeded") throw new StorageProblem("Your Google Drive is full.");
      const isBusy = status === 429 || status >= 500 || (status === 403 && /rateLimitExceeded$/i.test(reason) && reason !== "sharingRateLimitExceeded");
      if (!isBusy) throw new StorageProblem(`Google Drive refused something (${reason}).`);
      problem = new StorageProblem("Google Drive is too busy right now. FolioDraw will try again soon.");
      waitMs = Math.max(waitMs, Number(response.headers.get("Retry-After") ?? 0) * 1000 || 0);
      if (tries < TRIES - 1) await pause(waitMs);
    }
    throw problem;
  }

  async function search(q: string): Promise<Found[]> {
    const found: Found[] = [];
    let pageToken: string | undefined;
    do {
      const query = { q: `trashed = false and 'me' in owners and (${q})`, fields: "nextPageToken,files(id,name,modifiedTime,createdTime,md5Checksum)", pageSize: "1000", ...(pageToken && { pageToken }) };
      const answer = await (await call("GET", files, { query })).json();
      found.push(...answer.files);
      pageToken = answer.nextPageToken;
    } while (pageToken);
    return found.sort(newestFirst);
  }

  /** Searches for names that are asked for at the same time go together. */
  const asked = new Map<string, { found: Promise<Found[]>; done: (files: Found[]) => void; fail: (error: unknown) => void }>();
  function named(key: string): Promise<Found[]> {
    const known = asked.get(key);
    if (known) return known.found;
    if (!asked.size) setTimeout(searchAsked, 5);
    let done!: (files: Found[]) => void;
    let fail!: (error: unknown) => void;
    const found = new Promise<Found[]>((resolve, reject) => ([done, fail] = [resolve, reject]));
    asked.set(key, { found, done, fail });
    return found;
  }
  function searchAsked() {
    const all = [...asked];
    asked.clear();
    for (let i = 0; i < all.length; i += NAMES_AT_ONCE) {
      const some = all.slice(i, i + NAMES_AT_ONCE);
      search(some.map(([key]) => `name = ${quoted(key)}`).join(" or ")).then(
        (found) => some.forEach(([key, { done }]) => done(found.filter(({ name }) => name === key))),
        (error) => some.forEach(([, { fail }]) => fail(error)),
      );
    }
  }

  /** A new id from Google. With one, a file that's made twice because an answer got lost is still one file. */
  async function newId(): Promise<string> {
    while (!spareIds.length) {
      fetchingIds ??= call("GET", `${files}/generateIds`, { query: { count: `${IDS_AT_ONCE}`, space: "drive" } })
        .then((response) => response.json())
        .then(({ ids }) => void (spareIds = ids))
        .finally(() => (fetchingIds = null));
      await fetchingIds;
    }
    return spareIds.pop()!;
  }

  /** The oldest, if two devices made one at the same time. It's only for the user to see: files are found by name. */
  async function makeFolder(): Promise<string> {
    const [oldest] = (await search(isKind("folder"))).sort((a, b) => (a.createdTime < b.createdTime ? -1 : 1));
    if (oldest) return oldest.id;
    const body = JSON.stringify({ id: await newId(), name: FOLDER, mimeType: FOLDER_TYPE, appProperties: { kind: "folder" } });
    const { id } = JSON.parse(body);
    await call("POST", files, { headers: { "Content-Type": "application/json" }, body, accept: [409] });
    return id;
  }

  /** Hands over a file's content part by part. False if it isn't there. */
  async function get(key: string, take: (part: Uint8Array) => Promise<void> | void): Promise<boolean> {
    const mine = own.get(key);
    if (mine) return download(mine, take);
    const [newest] = await named(key);
    return !!newest && download(newest.id, take);
  }

  /** After a break it goes on where it stopped. */
  async function download(id: string, take: (part: Uint8Array) => Promise<void> | void): Promise<boolean> {
    let at = 0;
    for (let failures = 0; ; ) {
      const stop = new AbortController();
      let timer = setTimeout(() => stop.abort(), silenceMs);
      let isTaking = false;
      try {
        const response = await call("GET", `${files}/${id}`, { query: { alt: "media" }, headers: at ? { Range: `bytes=${at}-` } : {}, accept: [404, 416], signal: stop.signal });
        if (response.status === 404) return false;
        if (response.status === 416) return true; // it had all of it
        if (at && response.status !== 206) throw new StorageProblem(NO_CONNECTION); // all of it again: next time
        for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
          clearTimeout(timer);
          isTaking = true;
          await take(part);
          isTaking = false;
          at += part.length;
          failures = 0;
          timer = setTimeout(() => stop.abort(), silenceMs);
        }
        return true;
      } catch (error) {
        if (isTaking || error instanceof StorageProblem) throw error; // the disk's own failures say what they are
        check();
        if (++failures >= 3) throw new StorageProblem(NO_CONNECTION, { cause: error });
        await pause(1000 * 2 ** failures);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /** Sends content to a file that's there, or to a new one. False if it isn't there any more. */
  async function send(id: string | null, metadata: object | null, content: Uint8Array | { path: string }): Promise<boolean> {
    const method = id ? "PATCH" : "POST";
    const url = id ? `${upload}/${id}` : upload;
    // For a new file, 409 means that an earlier try worked.
    const accept = id ? [404] : [409];
    const isThere = (response: Response) => response.status !== 404;
    const size = content instanceof Uint8Array ? content.length : (await stat(content.path)).size;
    if (size > SMALL) return sendParts(method, url, metadata, content, size, accept);
    const data = content instanceof Uint8Array ? content : await readAll(content.path);
    if (id) return isThere(await call(method, url, { query: { uploadType: "media" }, headers: { "Content-Type": "application/octet-stream" }, body: data as BodyInit, accept }));
    const border = randomUUID();
    const body = Buffer.concat([
      Buffer.from(`--${border}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${border}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${border}--`),
    ]);
    return isThere(await call(method, url, { query: { uploadType: "multipart" }, headers: { "Content-Type": `multipart/related; boundary=${border}` }, body, accept }));
  }

  /** For large files: in parts, and after a break from where it stopped. */
  async function sendParts(method: string, url: string, metadata: object | null, content: Uint8Array | { path: string }, size: number, accept: number[]): Promise<boolean> {
    const file = content instanceof Uint8Array ? null : await open(content.path, "r");
    try {
      for (let sessions = 0; sessions < 3; sessions++) {
        const start = await call(method, url, {
          query: { uploadType: "resumable" },
          headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/octet-stream", "X-Upload-Content-Length": `${size}` },
          body: JSON.stringify(metadata ?? {}),
          accept,
        });
        if (start.status === 404) return false;
        if (start.status === 409) return true;
        const session = start.headers.get("Location")!;
        let at = 0;
        let failures = 0;
        let isAsking = false;
        while (failures < TRIES) {
          let response: Response | null = null;
          try {
            const length = Math.min(PART, size - at);
            const part = isAsking ? undefined : content instanceof Uint8Array ? content.subarray(at, at + length) : (await file!.read(Buffer.alloc(length), 0, length, at)).buffer;
            const range = isAsking ? `bytes */${size}` : `bytes ${at}-${at + length - 1}/${size}`;
            response = await fetch(session, { method: "PUT", headers: { "Content-Range": range }, ...(part && { body: part as BodyInit }), signal: AbortSignal.any([closed.signal, AbortSignal.timeout(10 * silenceMs)]) });
          } catch {
            check();
            // The connection broke. What arrived is asked for next.
          }
          if (response?.ok) return true;
          if (response?.status === 308) {
            const arrived = Number(/^bytes=0-(\d+)$/.exec(response.headers.get("Range") ?? "")?.[1] ?? -1) + 1;
            if (arrived > at) failures = 0;
            else if (!isAsking) failures++; // or it could go on like this forever
            at = arrived;
            isAsking = false;
            continue;
          }
          if (response && response.status < 500 && response.status !== 429) {
            const reason = (await response.json().catch(() => null))?.error?.errors?.[0]?.reason;
            if (reason === "storageQuotaExceeded") throw new StorageProblem("Your Google Drive is full.");
            break; // Google forgot this upload: from the start
          }
          isAsking = true;
          await pause(Math.min(MOST_WAIT_MS, 1000 * 2 ** failures++) + Math.random() * 1000);
        }
        if (failures >= TRIES) break;
      }
      throw new StorageProblem(NO_CONNECTION);
    } finally {
      await file?.close();
    }
  }

  const removeAll = (old: readonly string[]) => Promise.all(old.map((id) => call("DELETE", `${files}/${id}`, { accept: [404] })));

  return {
    close: () => closed.abort(),

    async devices() {
      const found = await search(isKind("device"));
      for (const [key, id] of own) {
        if (!key.startsWith("devices/") || found.some((file) => file.id === id)) continue;
        // Written a moment ago, or deleted by someone.
        const response = await call("GET", `${files}/${id}`, { query: { fields: "id,name,trashed,md5Checksum" }, accept: [404] });
        const file = response.ok ? await response.json() : null;
        if (file && !file.trashed) found.unshift(file);
        else own.delete(key);
      }
      const newest = new Map<string, string>();
      for (const { name, md5Checksum } of found) {
        const id = /^devices\/(.+)\.json$/.exec(name)?.[1];
        if (id && isId(id) && !newest.has(id)) newest.set(id, `${md5Checksum}`);
      }
      return [...newest].map(([id, version]) => ({ id, version }));
    },

    async read(key) {
      const parts: Uint8Array[] = [];
      return (await get(key, (part) => void parts.push(part))) ? new Uint8Array(Buffer.concat(parts)) : null;
    },

    async fetch(key, path) {
      const file = await open(path, "w");
      try {
        return await get(key, async (part) => void (await file.writeFile(part)));
      } finally {
        await file.close();
      }
    },

    async write(key, content) {
      const mine = own.get(key);
      if (mine && (await send(mine, null, content))) return;
      own.delete(key);
      const [newest, ...older] = await named(key);
      if (newest && (await send(newest.id, null, content))) {
        own.set(key, newest.id);
        await removeAll(older.map(({ id }) => id));
        return;
      }
      const id = await newId();
      folder ??= makeFolder().catch((error) => {
        folder = null;
        throw error;
      });
      await send(null, { id, name: key, parents: [await folder], appProperties: { kind: key.split("/")[0] === "devices" ? "device" : "part" } }, content);
      own.set(key, id);
    },

    async remove(key) {
      const mine = own.get(key);
      own.delete(key);
      await removeAll([...new Set([...(mine ? [mine] : []), ...(await named(key)).map(({ id }) => id)])]);
    },
  };
}

async function readAll(path: string): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}
