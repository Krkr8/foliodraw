import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { GoogleEndpoints } from "../../../src/main/sync/google";

/*
 * A small imitation of Google's sign-in and Drive, with what FolioDraw uses of
 * them, and with what can go wrong there.
 */

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  appProperties: Record<string, string>;
  parents: string[];
  content: Buffer;
  createdTime: string;
  modifiedTime: string;
  trashed: boolean;
  /** Someone else's, shared with this user. */
  isShared?: boolean;
  /** When a search finds it. Google's own can take a while. */
  foundFrom: number;
}
/** What happens to a request: another answer, a lost connection, or an answer that gets lost after the work was done. */
export type Fault = { status: number; reason?: string; headers?: Record<string, string> } | "lost" | "answer lost" | "half an answer";

const bodyOf = async (request: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
};

export class FakeGoogle {
  readonly files = new Map<string, DriveFile>();
  readonly requests: string[] = [];
  /** Asked before each request. */
  fault: (request: { method: string; path: string; headers: IncomingMessage["headers"] }) => Fault | undefined = () => undefined;
  /** How long a search doesn't know new files, in searches. */
  lag = 0;
  /** Refresh tokens that work. */
  readonly tokens = new Set<string>();
  answer: Record<string, string> = {};
  private readonly access = new Set<string>();
  private readonly codes = new Map<string, { challenge: string; redirect: string }>();
  private readonly uploads = new Map<string, { id: string | null; metadata: Partial<DriveFile>; size: number; content: Buffer }>();
  private count = 0;
  private searches = 0;
  private url = "";

  close = () => {};

  static async start(): Promise<FakeGoogle> {
    const google = new FakeGoogle();
    const server = createServer((request, response) => void google.handle(request, response).catch((error) => response.writeHead(500).end(String(error))));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    google.close = () => {
      server.closeAllConnections();
      server.close();
    };
    google.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return google;
  }

  get endpoints(): GoogleEndpoints {
    return { clientId: "folio.apps.googleusercontent.com", clientSecret: "not really one", auth: `${this.url}/auth`, token: `${this.url}/token`, api: this.url };
  }
  newToken(): string {
    const token = `refresh-${++this.count}`;
    this.tokens.add(token);
    return token;
  }
  /** Access tokens last an hour. */
  expire() {
    this.access.clear();
  }
  /** Searches find everything now. */
  catchUp() {
    for (const file of this.files.values()) file.foundFrom = 0;
  }
  named(name: string) {
    return [...this.files.values()].filter((file) => file.name === name && !file.trashed);
  }
  /** Everything in it, to see whether something changed. */
  versions() {
    return Object.fromEntries([...this.files.values()].map(({ id, name, modifiedTime }) => [`${name} ${id}`, modifiedTime]));
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url!, this.url);
    const { pathname: path } = url;
    const method = request.method!;
    const body = await bodyOf(request);
    this.requests.push(`${method} ${path}`);
    const fault = path.startsWith("/auth") ? undefined : this.fault({ method, path: path + url.search, headers: request.headers });
    if (fault === "lost") return void request.socket.destroy();
    if (typeof fault === "object") {
      response.writeHead(fault.status, { "Content-Type": "application/json", ...fault.headers });
      return void response.end(JSON.stringify({ error: { code: fault.status, errors: [{ reason: fault.reason ?? "backendError" }] } }));
    }
    const send = (status: number, value?: unknown, headers: Record<string, string> = {}) => {
      if (fault === "answer lost") return void request.socket.destroy();
      response.writeHead(status, { ...(value !== undefined && !Buffer.isBuffer(value) && { "Content-Type": "application/json" }), ...headers });
      response.end(value === undefined ? undefined : Buffer.isBuffer(value) ? value : JSON.stringify(value));
    };

    if (path === "/auth") {
      const { redirect_uri, state, code_challenge, code_challenge_method, scope, response_type } = Object.fromEntries(url.searchParams);
      if (code_challenge_method !== "S256" || response_type !== "code" || scope !== "https://www.googleapis.com/auth/drive.file") return send(400);
      const code = `code-${++this.count}`;
      this.codes.set(code, { challenge: code_challenge!, redirect: redirect_uri! });
      const answer = new URLSearchParams({ state: state!, ...(this.answer.error ? {} : { code }), ...this.answer });
      return send(302, undefined, { Location: `${redirect_uri}?${answer}` });
    }
    if (path === "/token") {
      const form = new URLSearchParams(body.toString());
      const access = `access-${++this.count}`;
      // Google wants it from desktop apps too, whatever its documentation says.
      if (form.get("client_secret") !== this.endpoints.clientSecret) return send(400, { error: "invalid_request", error_description: "client_secret is missing." });
      if (form.get("grant_type") === "refresh_token") {
        if (!this.tokens.has(form.get("refresh_token")!)) return send(400, { error: "invalid_grant" });
      } else {
        const code = this.codes.get(form.get("code")!);
        const isRight = code && code.redirect === form.get("redirect_uri") && createHash("sha256").update(form.get("code_verifier")!).digest("base64url") === code.challenge;
        if (!isRight) return send(400, { error: "invalid_grant" });
      }
      this.access.add(access);
      const scope = this.answer.granted ?? "https://www.googleapis.com/auth/drive.file";
      return send(200, { access_token: access, expires_in: 3599, scope, token_type: "Bearer", ...(form.get("grant_type") === "authorization_code" && { refresh_token: this.newToken() }) });
    }

    const session = this.uploads.get(url.searchParams.get("upload_id") ?? "");
    if (!session && !this.access.has(request.headers.authorization?.replace("Bearer ", "") ?? "")) return send(401, { error: { errors: [{ reason: "authError" }] } });
    const [, fileId] = /\/files\/([^/]+)$/.exec(path) ?? [];
    const media = url.searchParams.get("alt") === "media";
    const type = url.searchParams.get("uploadType");
    const put = (id: string | null, metadata: Partial<DriveFile>, content: Buffer) => {
      const now = new Date(Date.UTC(2027, 0, 1) + ++this.count * 1000).toISOString();
      const known = id ? this.files.get(id) : undefined;
      const file: DriveFile = known ?? { id: metadata.id ?? `made-${++this.count}`, name: "Untitled", mimeType: "application/octet-stream", appProperties: {}, parents: [], content, createdTime: now, modifiedTime: now, trashed: false, foundFrom: this.searches + this.lag };
      Object.assign(file, metadata, { content, modifiedTime: now });
      this.files.set(file.id, file);
      return { id: file.id, name: file.name };
    };

    if (path === "/drive/v3/files/generateIds") return send(200, { ids: Array.from({ length: Number(url.searchParams.get("count")) }, () => `id-${++this.count}`) });
    if (path.startsWith("/upload/")) {
      if (session) return this.goOn(request, body, session, url.searchParams.get("upload_id")!, put, send);
      if (fileId && !this.files.has(fileId)) return send(404);
      if (type === "media") return send(200, put(fileId!, {}, body));
      if (type === "multipart") {
        const [, border] = /boundary=(.+)$/.exec(request.headers["content-type"]!)!;
        const start = body.indexOf("\r\n\r\n") + 4;
        const end = body.indexOf(`\r\n--${border}`, start);
        const metadata = JSON.parse(body.subarray(start, end).toString());
        const from = body.indexOf("\r\n\r\n", end) + 4;
        if (metadata.id && this.files.has(metadata.id)) return send(409, { error: { errors: [{ reason: "fileIdInUse" }] } });
        return send(200, put(null, metadata, Buffer.from(body.subarray(from, body.lastIndexOf(`\r\n--${border}--`)))));
      }
      const metadata = body.length ? JSON.parse(body.toString()) : {};
      if (metadata.id && this.files.has(metadata.id)) return send(409, { error: { errors: [{ reason: "fileIdInUse" }] } });
      const upload = `upload-${++this.count}`;
      this.uploads.set(upload, { id: fileId ?? null, metadata, size: Number(request.headers["x-upload-content-length"]), content: Buffer.alloc(0) });
      return send(200, undefined, { Location: `${this.url}${path}?uploadType=resumable&upload_id=${upload}` });
    }
    if (path === "/drive/v3/files" && method === "GET") {
      this.searches++;
      const found = [...this.files.values()].filter((file) => file.foundFrom < this.searches && matches(file, url.searchParams.get("q")!));
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      const size = Number(url.searchParams.get("pageSize") ?? 100);
      const files = found.slice(from, from + size).map(({ content, foundFrom: _from, ...file }) => ({ ...file, md5Checksum: createHash("md5").update(content).digest("hex"), size: `${content.length}` }));
      return send(200, { files, ...(found.length > from + size && { nextPageToken: `${from + size}` }) });
    }
    if (path === "/drive/v3/files" && method === "POST") return send(200, put(null, JSON.parse(body.toString()), Buffer.alloc(0)));
    const file = this.files.get(fileId ?? "");
    if (!file) return send(404, { error: { errors: [{ reason: "notFound" }] } });
    if (method === "DELETE") {
      this.files.delete(file.id);
      return send(204);
    }
    if (media) {
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
      const part = file.content.subarray(from);
      if (fault !== "half an answer") return send(from ? 206 : 200, part);
      response.writeHead(from ? 206 : 200, { "Content-Length": part.length });
      return void response.write(part.subarray(0, part.length / 2), () => setTimeout(() => request.socket.destroy(), 20));
    }
    return send(200, { id: file.id, name: file.name, trashed: file.trashed, md5Checksum: createHash("md5").update(file.content).digest("hex") });
  }

  private goOn(request: IncomingMessage, body: Buffer, session: { id: string | null; metadata: Partial<DriveFile>; size: number; content: Buffer }, upload: string, put: (id: string | null, metadata: Partial<DriveFile>, content: Buffer) => unknown, send: (status: number, value?: unknown, headers?: Record<string, string>) => void) {
    const range = request.headers["content-range"]!;
    const [, from, to] = /^bytes (\d+)-(\d+)\//.exec(range) ?? [];
    if (from !== undefined) {
      if (Number(from) !== session.content.length || Number(to) - Number(from) + 1 !== body.length) return send(400);
      if (Number(to) + 1 < session.size && body.length % (256 * 1024)) return send(400);
      session.content = Buffer.concat([session.content, body]);
    }
    if (session.content.length === session.size) {
      const known = session.metadata.id && this.files.get(session.metadata.id);
      return send(200, known ? { id: known.id } : put(session.id, session.metadata, session.content));
    }
    send(308, undefined, session.content.length ? { Range: `bytes=0-${session.content.length - 1}` } : {});
    void upload;
  }
}

/** Only the kinds of searches FolioDraw makes. */
function matches(file: DriveFile, query: string): boolean {
  return query.split(" and (").every((part) => {
    if (part.endsWith(")")) return part.slice(0, -1).split(" or ").some((term) => matches(file, term));
    return part.split(/ and (?!value)/).every((term) => {
      const is = /^(\w+)\s*=\s*'((?:[^'\\]|\\.)*)'$/.exec(term);
      if (is) return (file as unknown as Record<string, unknown>)[is[1]!] === is[2]!.replace(/\\(.)/g, "$1");
      if (term === "trashed = false") return !file.trashed;
      if (term === "'me' in owners") return !file.isShared;
      const has = /^appProperties has \{ key='(\w+)' and value='(\w+)' \}$/.exec(term);
      if (has) return file.appProperties[has[1]!] === has[2];
      throw new Error(`A search the imitation doesn't know: ${term}`);
    });
  });
}
