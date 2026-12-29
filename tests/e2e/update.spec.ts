import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { launchApp } from "./app";

test("tells about a new version and opens its page", async () => {
  const server = createServer((_, res) =>
    res.end(JSON.stringify({ tag_name: "v9.0.0", body: "Better pens", html_url: "https://example.test/release", assets: [] })),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { app, page, close } = await launchApp({
    env: { FOLIODRAW_UPDATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
  });
  await app.evaluate(({ shell }) => {
    (globalThis as any).opened = [];
    shell.openExternal = async (url) => void (globalThis as any).opened.push(url);
  });
  const banner = page.getByRole("status", { name: "Update" });
  await expect(banner).toContainText("FolioDraw 9.0.0 is available");
  await banner.getByRole("button", { name: "What's new" }).click();
  await expect(banner).toContainText("Better pens");
  await banner.getByRole("button", { name: "Open download page" }).click();
  expect(await app.evaluate(() => (globalThis as any).opened)).toEqual(["https://example.test/release"]);
  await banner.getByRole("button", { name: "Later" }).click();
  await expect(banner).toBeHidden();
  await close();
  server.close();
});
