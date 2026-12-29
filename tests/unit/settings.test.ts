import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { SettingsStore } from "../../src/main/settings";

const file = async () => {
  const dir = await mkdtemp(join(tmpdir(), "foliodraw-settings-"));
  onTestFinished(() => rm(dir, { recursive: true }));
  return join(dir, "settings.json");
};

it("keeps changes and the device id between starts", async () => {
  const path = await file();
  const first = new SettingsStore(path);
  const { deviceId } = first.get();
  expect(deviceId).toMatch(/^[\w-]{10,}$/);
  first.set({ checkForUpdates: false });
  expect(new SettingsStore(path).get()).toMatchObject({ deviceId, checkForUpdates: false });
});
it("starts with defaults when the file is damaged, and keeps the damaged one", async () => {
  const path = await file();
  await writeFile(path, "{ broken");
  expect(new SettingsStore(path).get().checkForUpdates).toBe(true);
  expect(await readFile(`${path}.damaged`, "utf8")).toBe("{ broken");
});
