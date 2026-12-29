import { expect, it } from "vitest";
import { BadName, checkName } from "../../../src/main/vault/names";

it.each(["محاضرة ١", "Idea 💡", "Physics (1)", "v1.2", "x".repeat(120), "م".repeat(120)])("accepts %s", (name) =>
  expect(checkName(name)).toBe(name.normalize("NFC")),
);
it("stores one form of letters that can be written in two ways", () => expect(checkName("Cafe\u0301")).toBe("Caf\u00e9"));
it.each(["", " ", ".", "..", ".hidden", "a/b", "a\\b", "a:b", "a?b", 'a"b', "a\u0007b", "CON", "con", "nul.txt", "COM1", "end.", "end ", " start", "x".repeat(121), "💡".repeat(61), "a.folio"])(
  "refuses %j",
  (name) => expect(() => checkName(name)).toThrow(BadName),
);
