import { net, protocol } from "electron";
import { join, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

/** The built interface is served from here, so it has a proper web origin. */
export const APP_ORIGIN = "app://foliodraw";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src https:", // web pages people embed in a drawing
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

/** Must run before the app is ready. */
export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

export function serveApp(root: string) {
  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const file = join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
    const inside = relative(root, file);
    if (url.host !== "foliodraw" || inside.startsWith("..") || isAbsolute(inside)) return new Response(null, { status: 404 });
    try {
      const response = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(response.headers);
      headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
