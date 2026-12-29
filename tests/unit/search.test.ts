import { describe, expect, it } from "vitest";
import { search } from "../../src/renderer/sidebar/search";

const items = ["Physics/Lecture 1", "Physics/Homework", "Biophysics", "Café plans", "محاضرات/الفيزياء", "أفكار"].map((path) => ({ path, name: path.split("/").at(-1)! }));
const find = (text: string) => search(items, text).map((item) => item.path);

describe("search", () => {
  it("ignores case and finds folders too", () => expect(find("PHY")).toEqual(["Biophysics", "Physics/Lecture 1", "Physics/Homework"]));
  it("puts names that start with the text first", () => expect(find("h")[0]).toBe("Physics/Homework"));
  it("finds every word, in any order", () => expect(find("1 phys")).toEqual(["Physics/Lecture 1"]));
  it("ignores accents", () => expect(find("cafe")).toEqual(["Café plans"]));
  it("treats Arabic spelling variants as equal", () => {
    expect(find("افكار")).toEqual(["أفكار"]);
    expect(find("الفِيزياء")).toEqual(["محاضرات/الفيزياء"]);
  });
  it("keeps the order when there is no text", () => expect(find(" ")).toEqual(items.map((item) => item.path)));
});
