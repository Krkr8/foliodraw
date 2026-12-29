import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../../src/shared/update";

const { app, spawn } = vi.hoisted(() => ({
  app: { current: null as unknown as import("node:events").EventEmitter & { quit: ReturnType<typeof vi.fn> } },
  spawn: vi.fn((..._args: unknown[]) => ({ unref() {} })),
}));
vi.mock("electron", () => ({
  // A new one for every test, though the updater holds on to the first.
  app: new Proxy(
    {},
    {
      get(_target, name) {
        const value = Reflect.get(app.current, name) as unknown;
        return typeof value === "function" && !vi.isMockFunction(value) ? value.bind(app.current) : value;
      },
    },
  ),
  net: { fetch: async () => new Response("x") },
  shell: {},
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../../../src/main/update/key", () => ({ UPDATE_KEY: "" }));
vi.mock("../../../src/main/update/kind", () => ({ linuxKind: () => "appimage" }));
vi.mock("../../../src/main/update/installers", () => ({ downloadTo: async () => {}, installAppImage: async () => {}, installTar: async () => {} }));
vi.mock("../../../src/main/update/verify", () => ({ UpdateRejected: class extends Error {}, verifySums: () => new Map([["f", "sum"]]), verifyFile: async () => {} }));
vi.mock("../../../src/main/update/release", () => ({ findUpdate: async () => ({ version: "2.0.0", notes: "", fileName: "f", fileUrl: "f", sumsUrl: "s", sigUrl: "g", pageUrl: "p" }) }));

const onLinux = process.platform === "win32" ? it.skip : it;

beforeEach(() => {
  spawn.mockClear();
  app.current = Object.assign(new EventEmitter(), { quit: vi.fn(), isPackaged: true, getVersion: () => "1.0.0", getPath: () => "/tmp" });
});

async function restarting() {
  const { Updater } = await import("../../../src/main/update/updater");
  let status!: UpdateStatus;
  const updater = new Updater(() => true, (next) => (status = next));
  await updater.check();
  await updater.install();
  expect(status.state).toBe("restarting");
  expect(app.current.quit).toHaveBeenCalledOnce();
  return { updater, status: () => status };
}

onLinux("starts the new version once the app has quit", async () => {
  await restarting();
  app.current.emit("quit");
  expect(spawn).toHaveBeenCalledOnce();
});

onLinux("offers the update again if the window stays open, and doesn't restart later", async () => {
  const { updater, status } = await restarting();
  updater.keptOpen();
  expect(status()).toMatchObject({ state: "available", version: "2.0.0" });
  app.current.emit("quit");
  expect(spawn).not.toHaveBeenCalled();
  await updater.install();
  app.current.emit("quit");
  expect(spawn).toHaveBeenCalledOnce();
});
