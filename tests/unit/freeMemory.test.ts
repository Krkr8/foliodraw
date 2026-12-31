import type { WebContents } from "electron";
import { expect, it } from "vitest";
import { freeMemory } from "../../src/main/freeMemory";

function fake({ isAttached = false, fails = false } = {}) {
  const said: string[] = [];
  const tools = {
    isAttached: () => isAttached,
    attach: () => said.push("attach"),
    detach: () => said.push("detach"),
    sendCommand: async (name: string, { suppressed, level }: { suppressed?: boolean; level?: string }) => {
      said.push(`${name} ${level ?? suppressed}`);
      if (fails && level) throw new Error("no such command");
    },
  };
  return { said, contents: { debugger: tools } as unknown as WebContents };
}

it("says for a moment that memory is short, and takes it back", async () => {
  const { said, contents } = fake();
  await freeMemory(contents);
  expect(said).toEqual(["attach", "Memory.setPressureNotificationsSuppressed true", "Memory.simulatePressureNotification critical", "Memory.setPressureNotificationsSuppressed false", "detach"]);
});

it("lets go also when it doesn't work, and stays away while someone else uses the tools", async () => {
  const broken = fake({ fails: true });
  await freeMemory(broken.contents);
  expect(broken.said.at(-1)).toBe("detach");
  const taken = fake({ isAttached: true });
  await freeMemory(taken.contents);
  expect(taken.said).toEqual([]);
});
