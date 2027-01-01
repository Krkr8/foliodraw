import { request } from "node:http";
import { describe, expect, it } from "vitest";
import { Access, signIn } from "../../../src/main/sync/google";
import { startGoogle } from "./startGoogle";

/** A browser in which someone agrees at once. */
const browser = (url: string) => void fetch(url).catch(() => {});

describe("signing in", () => {
  it("gets a token that works, and tells the user to come back", async () => {
    const google = await startGoogle();
    let page = "";
    const token = await signIn(google.endpoints, { fetch, open: (url) => void fetch(url).then(async (response) => (page = await response.text())) });
    expect(google.tokens.has(token)).toBe(true);
    await expect.poll(() => page).toContain("You can close this page");
    const access = new Access(google.endpoints, () => token, fetch);
    expect(await access.get()).toBe(await access.get());
  });

  it("asks Google only for the files FolioDraw makes", async () => {
    const google = await startGoogle();
    let asked = "";
    await signIn(google.endpoints, { fetch, open: (url) => (asked = url) && browser(url) });
    const { searchParams } = new URL(asked);
    expect(searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
    expect(searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect([...searchParams.keys()].sort()).toEqual(["access_type", "client_id", "code_challenge", "code_challenge_method", "prompt", "redirect_uri", "response_type", "scope", "state"]);
  });

  it("doesn't trip over a strange request", async () => {
    const google = await startGoogle();
    let status = 0;
    const open = (url: string) => {
      const { port } = new URL(new URL(url).searchParams.get("redirect_uri")!);
      request({ host: "127.0.0.1", port, path: "//" }, (response) => ((status = response.statusCode!), browser(url))).end();
    };
    expect(google.tokens.has(await signIn(google.endpoints, { fetch, open }))).toBe(true);
    expect(status).toBe(400);
  });

  it("isn't fooled by another program that calls the address with its own code", async () => {
    const google = await startGoogle();
    google.answer = { state: "wrong" };
    const stop = new AbortController();
    let status = 0;
    const going = signIn(google.endpoints, { fetch, signal: stop.signal, open: (url) => void fetch(url).then((response) => ((status = response.status), stop.abort())) });
    await expect(going).rejects.toThrow("cancelled");
    expect(status).toBe(400);
    expect(google.requests).not.toContain("POST /token");
  });

  it("says so if the user doesn't allow it, or only allows a part", async () => {
    const google = await startGoogle();
    google.answer = { error: "access_denied" };
    await expect(signIn(google.endpoints, { fetch, open: browser })).rejects.toThrow("didn't allow");
    google.answer = { granted: "openid" };
    await expect(signIn(google.endpoints, { fetch, open: browser })).rejects.toThrow("didn't allow");
  });

  it("can be cancelled, and leaves nothing listening", async () => {
    const google = await startGoogle();
    const stop = new AbortController();
    let address = "";
    const going = signIn(google.endpoints, { fetch, signal: stop.signal, open: (url) => ((address = new URL(url).searchParams.get("redirect_uri")!), stop.abort()) });
    await expect(going).rejects.toThrow("cancelled");
    await expect(fetch(address)).rejects.toThrow();
  });
});

describe("access", () => {
  it("is renewed when it ran out", async () => {
    const google = await startGoogle();
    let now = 0;
    const access = new Access(google.endpoints, () => google.newToken(), fetch, () => now);
    const first = await access.get();
    now = 3_550_000;
    expect(await access.get()).not.toBe(first);
    const [one, two] = await Promise.all([access.renew(), access.renew()]);
    expect(one).toBe(two);
  });

  it("asks to sign in again if Google took it away", async () => {
    const google = await startGoogle();
    const access = new Access(google.endpoints, () => "old", fetch);
    await expect(access.get()).rejects.toMatchObject({ needsSignIn: true, message: expect.stringContaining("Sign in") });
  });

  it("asks for the sign-in each time, as a keyring can be locked for a while", async () => {
    const google = await startGoogle();
    let kept = "";
    const access = new Access(google.endpoints, () => kept, fetch);
    await expect(access.get()).rejects.toMatchObject({ needsSignIn: true });
    kept = google.newToken();
    expect(await access.get()).toMatch(/^access-/);
  });
});
