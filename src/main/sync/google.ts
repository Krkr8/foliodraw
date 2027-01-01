import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { StorageProblem } from "./storage";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GoogleEndpoints {
  /** Says which app is asking. It isn't a secret. */
  clientId: string;
  /** Google wants it, although it knows that a desktop app can't keep one. */
  clientSecret?: string;
  auth: string;
  token: string;
  api: string;
}

/** FolioDraw's own project at Google. Without an id, Google Drive isn't offered. */
export const GOOGLE: GoogleEndpoints = {
  clientId: "",
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  api: "https://www.googleapis.com",
};

/** Only files that FolioDraw made. Google shows it nothing else, not even the user's name. */
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const ANSWER_MS = 10 * 60_000;
const REQUEST_MS = 30_000;
/** Renewed this long before it ends. */
const EARLY_MS = 60_000;

export const NO_CONNECTION = "There's no connection to Google Drive right now.";

/** What a request that got no answer means. */
export function connectionProblem(error: unknown): StorageProblem {
  const isClock = /CERT_(DATE|HAS_EXPIRED|NOT_YET)/.test(`${error} ${(error as Error).cause}`);
  return new StorageProblem(isClock ? "A safe connection to Google isn't possible. Check this computer's date and time." : NO_CONNECTION, { cause: error });
}

const page = (title: string, text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>FolioDraw</title><style>body{font:18px/1.5 system-ui,sans-serif;margin:20vh auto;max-width:28em;padding:0 1em;text-align:center;color-scheme:light dark}</style><h1>${title}</h1><p>${text}</p></html>`;

/**
 * Asks the user for access to Drive in their own browser. Google sends the
 * answer to an address on this computer that only exists meanwhile. Returns the
 * token that lasts. The message of an error is for the user.
 */
export async function signIn(google: GoogleEndpoints, { fetch, open, signal }: { fetch: Fetch; open: (url: string) => void; signal?: AbortSignal }): Promise<string> {
  const [verifier, state] = [randomBytes(48).toString("base64url"), randomBytes(24).toString("base64url")];
  const server = createServer();
  await new Promise<void>((done, fail) => {
    server.on("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const code = await new Promise<string>((done, fail) => {
      const cancel = () => fail(new Error("Signing in was cancelled."));
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) return cancel();
      timer = setTimeout(() => fail(new Error("Signing in took too long. Try again.")), ANSWER_MS);
      server.on("request", (request, response) => {
        const isUrl = URL.canParse(request.url!, redirect);
        const { pathname, searchParams } = new URL(isUrl ? request.url! : "/", redirect);
        const answer = (status: number, title: string, text: string) => response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", Connection: "close" }).end(page(title, text));
        // Other programs on this computer can call this address too.
        if (pathname !== "/" || searchParams.get("state") !== state) return void answer(400, "That didn't work", "This page isn't from the sign-in FolioDraw is waiting for.");
        const code = searchParams.get("code");
        if (!code) {
          answer(200, "Not connected", "You can close this page and go back to FolioDraw.");
          return fail(new Error("You didn't allow FolioDraw to use Google Drive."));
        }
        answer(200, "Almost done", "You can close this page and go back to FolioDraw.");
        done(code);
      });
      const query = new URLSearchParams({
        client_id: google.clientId,
        redirect_uri: redirect,
        response_type: "code",
        scope: SCOPE,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        access_type: "offline",
        prompt: "consent select_account",
      });
      open(`${google.auth}?${query}`);
    });
    const answer = await ask(google, fetch, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect });
    if (typeof answer.refresh_token !== "string" || !`${answer.scope}`.split(" ").includes(SCOPE)) throw new Error("You didn't allow FolioDraw to use Google Drive.");
    return answer.refresh_token;
  } finally {
    clearTimeout(timer);
    server.close();
    setTimeout(() => server.closeAllConnections(), 1000).unref(); // the browser gets its page first
  }
}

async function ask(google: GoogleEndpoints, fetch: Fetch, form: Record<string, string>): Promise<Record<string, unknown>> {
  const request = { method: "POST", body: new URLSearchParams({ client_id: google.clientId, ...(google.clientSecret && { client_secret: google.clientSecret }), ...form }), signal: AbortSignal.timeout(REQUEST_MS) };
  const response = await fetch(google.token, request).catch((error) => {
    throw connectionProblem(error);
  });
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  if (response.status === 429 || response.status >= 500) throw new StorageProblem("Google is too busy right now. FolioDraw will try again soon.");
  if (answer.error !== "invalid_grant") throw new StorageProblem(`Google didn't let FolioDraw in (${answer.error ?? response.status}).`);
  throw signInAgain();
}

function signInAgain(): StorageProblem {
  const problem = new StorageProblem("Google doesn't let FolioDraw in any more. Sign in again.");
  problem.needsSignIn = true;
  return problem;
}

/** Gets the short-lived tokens that every request needs. */
export class Access {
  private token = "";
  private until = 0;
  private renewing: Promise<string> | null = null;

  constructor(
    private readonly google: GoogleEndpoints,
    /** Empty if the user has to sign in again. Asked each time, as a keyring can be locked for a while. */
    private readonly refreshToken: () => string | Promise<string>,
    private readonly fetch: Fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<string> {
    return this.now() < this.until - EARLY_MS ? this.token : this.renew();
  }

  renew(): Promise<string> {
    return (this.renewing ??= this.askAgain().finally(() => (this.renewing = null)));
  }

  private async askAgain(): Promise<string> {
    const token = await this.refreshToken();
    if (!token) throw signInAgain();
    const { access_token, expires_in } = await ask(this.google, this.fetch, { grant_type: "refresh_token", refresh_token: token });
    this.token = `${access_token}`;
    this.until = this.now() + Number(expires_in) * 1000;
    return this.token;
  }
}
