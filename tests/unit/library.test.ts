import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { LibraryStore } from "../../src/main/library";

let folder: string;
beforeEach(async () => void (folder = await mkdtemp(join(tmpdir(), "foliodraw-test-library-"))));
afterEach(() => rm(folder, { recursive: true, force: true }));

it("starts empty and keeps the last library", async () => {
  const file = join(folder, "library.json");
  const store = new LibraryStore(file);
  expect(await store.get()).toEqual([]);
  await Promise.all([1, 2, 3].map((id) => store.set([{ id }])));
  expect(await new LibraryStore(file).get()).toEqual([{ id: 3 }]);
});

it("keeps a copy of a damaged library", async () => {
  const file = join(folder, "library.json");
  await writeFile(file, "[{");
  expect(await new LibraryStore(file).get()).toEqual([]);
  expect(await readFile(`${file}.damaged`, "utf8")).toBe("[{");
});
