import { expect, it } from "vitest";
import { withoutMarks, withVisualOrder } from "../../src/main/rightToLeft";

const map = (...lines: string[]) => `/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${lines.join("\n")}\nendcmap\nend`;

it("turns joined letters around, and uses plain letters instead of their shapes", () => {
  const written = withVisualOrder(map("3 beginbfchar", "<01A6> <FEFC>", "<01B4> <06440645>", "<0129> <0645>", "endbfchar"));
  expect(written).toContain("<01A6> <06270644>"); // lam-alef, from left to right
  expect(written).toContain("<01B4> <06450644>");
  expect(written).toContain("<0129> <0645>");
  expect(written).toMatch(/begincodespacerange[\s\S]*endcodespacerange[\s\S]*endcmap/);
});

it("understands ranges", () => {
  const written = withVisualOrder(map("2 beginbfrange", "<0010> <0012> <FE8D>", "<0020> <0021> [<0041> <FEFB>]", "endbfrange"));
  for (const line of ["<0010> <0627>", "<0011> <0627>", "<0012> <0628>", "<0020> <0041>", "<0021> <06270644>"]) expect(written).toContain(line);
});

it("leaves maps without such letters exactly as they are", () => {
  const latin = map("1 beginbfchar", "<0001> <00660069>", "endbfchar"); // the joined letters fi
  expect(withVisualOrder(latin)).toBe(latin);
});

it("makes lists of at most 100, as readers expect", () => {
  const lines = Array.from({ length: 250 }, (_, i) => `<${(i + 1).toString(16).padStart(4, "0")}> <0645>`);
  const written = withVisualOrder(map("250 beginbfchar", ...lines, "endbfchar"));
  expect([...written.matchAll(/(\d+) beginbfchar/g)].map(([, count]) => count)).toEqual(["100", "100", "50"]);
});

it("keeps what a letter with vowel marks means", () => {
  const letter = ["/Span<</ActualText <FEFF0645064F> >> BDC", "13 0 Td <0229> Tj", "-1 0 Td <0137> Tj", "EMC"];
  expect(withoutMarks(["/ReversedChars BMC", ...letter, "EMC"].join("\n"))).toBe(letter.join("\n"));
});

it("removes only the marks for reversed text", () => {
  const text = ["BT", "/ReversedChars BMC", "/F6 20 Tf", "<0129> Tj", "/Span<</ActualText <FEFF06440627> >> BDC", "14.5 0 Td <01A6> Tj", "EMC", "EMC", "ET", "/Layer BMC", "BT", "/Span<</ActualText <FEFF0041> >> BDC", "<0001> Tj", "EMC", "ET", "EMC"];
  expect(withoutMarks(text.join("\n"))).toBe(["BT", "/F6 20 Tf", "<0129> Tj", "14.5 0 Td <01A6> Tj", "ET", "/Layer BMC", "BT", "/Span<</ActualText <FEFF0041> >> BDC", "<0001> Tj", "EMC", "ET", "EMC"].join("\n"));
});
