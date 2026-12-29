import { expect, it } from "vitest";
import { byPosition, positionsAfter } from "../../src/shared/positions";
import type { PageHead } from "../../src/shared/types";

const head = (id: string, position: string) => ({ id, position: { v: position, n: 1, d: "d" } }) as PageHead;
/** The order after inserting `ids` after a page. */
function insert(pages: PageHead[], after: string | null, ids: string[]): PageHead[] {
  const { positions, moved } = positionsAfter(pages, after, ids.length);
  const places = new Map(moved.map(({ id, position }) => [id, position]));
  return [...pages.map((page) => (places.has(page.id) ? head(page.id, places.get(page.id)!) : page)), ...ids.map((id, i) => head(id, positions[i]!))].sort(byPosition);
}
const names = (pages: PageHead[]) => pages.map(({ id }) => id).join("");

it("puts many pages between two others, in order", () => {
  const pages = [head("a", "a0"), head("z", "a1")];
  expect(names(insert(pages, "a", [..."bcdefgh"]))).toBe("abcdefghz");
  expect(names(insert(pages, null, [..."bcdefgh"]))).toBe("bcdefghaz");
  expect(names(insert(pages, "z", [..."bcdefgh"]))).toBe("azbcdefgh");
});

it("goes right after a page that shares its position with others", () => {
  const pages = [head("a", "a0"), head("b", "a0"), head("c", "a0"), head("z", "a1")];
  expect(names(insert(pages, "a", [..."123"]))).toBe("a123bcz");
});

it("keeps pages together that two devices inserted at the same place", () => {
  const pages = [head("a", "a0"), head("z", "a1")];
  for (let i = 0; i < 200; i++) {
    const one = insert(pages, "a", [..."bcdef"]).filter(({ id }) => !"az".includes(id));
    const two = insert(pages, "a", [..."BCDEF"]).filter(({ id }) => !"az".includes(id));
    expect(["abcdefBCDEFz", "aBCDEFbcdefz"]).toContain(names([...pages, ...one, ...two].sort(byPosition)));
  }
});

it("keeps positions short, also after inserting at the same place again and again", () => {
  let pages = [head("a", "a0"), head("z", "a1")];
  for (let i = 0; i < 50; i++) pages = insert(pages, "a", [`${i}-1`, `${i}-2`]);
  expect(Math.max(...pages.map(({ position }) => position.v.length))).toBeLessThan(250);
  expect(Math.max(...positionsAfter([head("a", "a0")], "a", 1000).positions.map((position) => position.length))).toBeLessThan(12);
});
