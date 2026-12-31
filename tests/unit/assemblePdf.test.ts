import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream, PDFString, rgb, type PDFPage } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assemblePdf, type FinalPage } from "../../src/main/assemblePdf";
import { makePdf, type TestPage } from "../pdfs";

let folder: string;
beforeAll(async () => void (folder = await mkdtemp(join(tmpdir(), "foliodraw-assemble-"))));
afterAll(() => rm(folder, { recursive: true, force: true }));

let count = 0;
const counts = new Map<string, number>();
const stored = async (bytes: Uint8Array, pageCount: number) => {
  const path = join(folder, `${++count}.pdf`);
  counts.set(path, pageCount);
  await writeFile(path, bytes);
  return path;
};
const file = async (pages: TestPage[], options?: Parameters<typeof makePdf>[1]) => stored(await makePdf(pages, options), pages.length);

/** What printing gives: a blue square 10 points from the page's top left corner as it's shown, 20 large, and a word in it. */
async function printed(...sizes: [number, number][]) {
  const pdf = await PDFDocument.create();
  for (const [i, [width, height]] of sizes.entries()) {
    const page = pdf.addPage([width, height]);
    page.drawRectangle({ x: 10, y: height - 30, width: 20, height: 20, color: rgb(0, 0, 1) });
    page.drawText(`written${i + 1}`, { x: 10, y: height - 25, size: 5 });
  }
  return pdf.save();
}

async function read(bytes: Uint8Array) {
  const pdf = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    const words = items.flatMap((item) => ("str" in item && item.str.trim() ? [item] : []));
    /** Where each word begins on the page as it's shown, from its top left. */
    const places = Object.fromEntries(words.map(({ str, transform }) => [str, viewport.convertToViewportPoint(transform[4], transform[5]).map(Math.round)]));
    const links = [];
    for (const link of await page.getAnnotations()) {
      if (link.url) links.push(link.url);
      else if (typeof link.dest === "string") links.push(link.dest);
      else if (link.dest) links.push(await pdf.getPageIndex(link.dest[0]).then((index) => index + 1, () => null)); // null: to a page that is gone
    }
    pages.push({ size: [Math.round(viewport.width), Math.round(viewport.height)], text: words.map(({ str }) => str).join("|"), places, links });
  }
  const outline = await pdf.getOutline();
  const chapters = await Promise.all((outline ?? []).map(async ({ title, dest }) => [title, (await pdf.getPageIndex((dest as object[])[0] as never)) + 1]));
  const { info } = await pdf.getMetadata();
  return { pages, chapters, title: (info as { Title?: string }).Title };
}
const original = (path: string, page: number, printed = false): FinalPage => ({ original: { path, page, of: counts.get(path)! }, printed });
/** All words in the file, also those that no reader shows. */
async function everythingIn(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.context
    .enumerateIndirectObjects()
    .map(([, object]) => (object instanceof PDFRawStream ? `${object.dict} ${Buffer.from(decodePDFRawStream(object).decode()).toString("latin1")}` : `${object}`))
    .join("\n")
    // pdf-lib writes the letters of a text as hexadecimal numbers.
    .replace(/<([0-9A-Fa-f]+)>/g, (_, codes: string) => Buffer.from(codes, "hex").toString("latin1"));
}
const pageCountIn = async (bytes: Uint8Array) => [...(await everythingIn(bytes)).matchAll(/\/Type \/Page\b/g)].length;
const link = (pdf: PDFDocument, more: object) => pdf.context.register(pdf.context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 100, 100], ...more }));
const setLinks = (page: PDFPage, links: ReturnType<typeof link>[]) => page.node.set(PDFName.of("Annots"), page.doc.context.obj(links));
const texts = (pages: { text: string }[]) => pages.map(({ text }) => text);

it("joins what was printed, as before", async () => {
  const bytes = await assemblePdf({ parts: [await printed([200, 300], [300, 200]), await printed([100, 100])], title: "Notes" });
  const { pages, title } = await read(bytes);
  expect(title).toBe("Notes");
  expect(pages.map(({ size }) => size)).toEqual([[200, 300], [300, 200], [100, 100]]);
});

describe("over the original pages", () => {
  it("puts pages in their new order, with others between them", async () => {
    const path = await file([{}, {}, {}, {}]);
    const bytes = await assemblePdf({ parts: [await printed([595, 842], [400, 400])], title: "Notes", pages: [original(path, 3), original(path, 1, true), { printed: true }, original(path, 4)] });
    const { pages } = await read(bytes);
    expect(texts(pages)).toEqual(["Page 3", "Page 1|written1", "written2", "Page 4"]);
    expect(pages.map(({ size }) => size)).toEqual([[595, 842], [595, 842], [400, 400], [595, 842]]);
  });

  for (const turned of [0, 90, 180, 270])
    for (const crop of [undefined, [40, 100, 300, 200] as [number, number, number, number]])
      it(`writes at the right place on a page turned by ${turned}°${crop ? " and cropped" : ""}`, async () => {
        const [width, height] = crop ? [crop[2], crop[3]] : [595, 842];
        const shown: [number, number] = turned % 180 ? [height, width] : [width, height];
        const path = await file([{ turned, crop }]);
        const { pages } = await read(await assemblePdf({ parts: [await printed(shown)], title: "", pages: [original(path, 1, true)] }));
        expect(pages[0]!.size).toEqual(shown);
        const [x, y] = pages[0]!.places.written1!;
        expect(Math.abs(x! - 10)).toBeLessThanOrEqual(1);
        expect(Math.abs(y! - 25)).toBeLessThanOrEqual(1);
      });

  it("fits pages with a unit of their own", async () => {
    const pdf = await PDFDocument.load(await makePdf([{ size: [300, 400] }]));
    pdf.getPage(0).node.set(PDFName.of("UserUnit"), pdf.context.obj(2));
    const path = await stored(await pdf.save(), pdf.getPageCount());
    const { pages } = await read(await assemblePdf({ parts: [await printed([600, 800])], title: "", pages: [original(path, 1, true)] }));
    expect(pages[0]!.size).toEqual([600, 800]);
    expect(pages[0]!.places.written1).toEqual([10, 25]);
  });

  it("keeps links, chapters and the title", async () => {
    const pdf = await PDFDocument.load(await makePdf([{}, {}, {}]));
    pdf.setTitle("Physics 101");
    const refs = pdf.getPages().map(({ ref }) => ref);
    setLinks(pdf.getPage(0), [
      link(pdf, { Dest: [refs[2]!, "Fit"] }),
      link(pdf, { Dest: [refs[1]!, "Fit"] }),
      link(pdf, { A: { S: "URI", URI: PDFString.of("https://example.test/") } }),
    ]);
    const [root, first] = [pdf.context.nextRef(), pdf.context.nextRef()];
    pdf.context.assign(root, pdf.context.obj({ Type: "Outlines", First: first, Last: first, Count: 1 }));
    pdf.context.assign(first, pdf.context.obj({ Title: PDFString.of("Waves"), Parent: root, Dest: [refs[2]!, "Fit"] }));
    pdf.catalog.set(PDFName.of("Outlines"), root);
    const path = await stored(await pdf.save(), pdf.getPageCount());

    // The second page is gone, one was added before the third.
    const { pages, chapters, title } = await read(await assemblePdf({ parts: [await printed([595, 842], [595, 842])], title: "Notes", pages: [original(path, 1, true), { printed: true }, original(path, 3)] }));
    expect(title).toBe("Physics 101");
    expect(pages[0]!.links).toEqual([3, null, "https://example.test/"]);
    expect(chapters).toEqual([["Waves", 3]]);
  });

  it("doesn't keep deleted pages hidden in the file", async () => {
    const path = await file([{ text: "stays" }, { text: "secret" }]);
    const bytes = await assemblePdf({ parts: [], title: "", pages: [original(path, 1)] });
    const pdf = await PDFDocument.load(bytes);
    const everything = pdf.context.enumerateIndirectObjects().map(([, object]) => ("contents" in object ? Buffer.from(object.contents as Uint8Array).toString("latin1") : `${object}`));
    expect(bytes.length).toBeLessThan((await assemblePdf({ parts: [], title: "", pages: [original(path, 1), original(path, 2)] })).length - 200);
    expect(everything.filter((text) => /\/Type \/Page\b/.test(text))).toHaveLength(1);
  });

  it("takes pages from several files, and one page twice", async () => {
    const [big, small] = [await file([{}, {}, {}]), await file([{ text: "Slide" }])];
    const pages = [original(small, 1, true), original(big, 1), original(big, 2, true), original(big, 2), original(small, 1)];
    const read1 = await read(await assemblePdf({ parts: [await printed([595, 842], [595, 842])], title: "Both", pages }));
    expect(texts(read1.pages)).toEqual(["Slide|written1", "Page 1", "Page 2|written2", "Page 2", "Slide"]);
  });

  it("doesn't take the wrong pages from a file that it counts differently from the app", async () => {
    const path = await file([{}, {}, {}], { damaged: true });
    await expect(assemblePdf({ parts: [], title: "", pages: [{ original: { path, page: 2, of: 3 }, printed: false }] })).rejects.toThrow("pages");
  });

  it("reads files that only need a password for changing them", async () => {
    const pdf = await PDFDocument.load(await makePdf([{}]));
    pdf.encrypt({ ownerPassword: "owner" });
    const path = await stored(await pdf.save(), pdf.getPageCount());
    const { pages } = await read(await assemblePdf({ parts: [await printed([595, 842])], title: "", pages: [original(path, 1, true)] }));
    expect(texts(pages)).toEqual(["Page 1|written1"]);
  });

  describe("with forms", () => {
    /** Two text fields on the first page, the first one where printing writes, and one on the second. */
    async function form(turned = 0) {
      const pdf = await PDFDocument.load(await makePdf([{ turned }, {}]));
      const [first, second] = pdf.getPages() as [PDFPage, PDFPage];
      const add = (name: string, value: string, page: PDFPage, x: number, y: number) => {
        const field = pdf.getForm().createTextField(name);
        field.setText(value);
        field.addToPage(page, { x, y, width: 90, height: 20 });
      };
      const top = turned === 90 ? [5, 5] : [5, 815];
      add("answer", "typed", first, top[0]!, top[1]!);
      add("other", "untouched", first, 300, 300);
      add("last", "secret", second, 300, 300);
      return stored(await pdf.save(), 2);
    }
    const fieldsOn = async (bytes: Uint8Array, number: number) => {
      const pdf = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
      const fields = (await (await pdf.getPage(number)).getAnnotations()).filter(({ subtype }) => subtype === "Widget");
      return fields.map(({ fieldName, fieldValue }) => `${fieldName}: ${fieldValue}`);
    };
    const ink: FinalPage["ink"] = [[10, 10, 30, 30]];

    for (const turned of [0, 90])
      it(`puts writing over a field, and leaves the others as they are, on a page turned by ${turned}°`, async () => {
        const path = await form(turned);
        const size: [number, number] = turned ? [842, 595] : [595, 842];
        const bytes = await assemblePdf({ parts: [await printed(size)], title: "", pages: [{ ...original(path, 1, true), ink }, original(path, 2)] });
        const { pages } = await read(bytes);
        expect(pages[0]!.text).toBe("Page 1|typed|written1");
        expect(await fieldsOn(bytes, 1)).toEqual(["other: untouched"]);
        expect(await fieldsOn(bytes, 2)).toEqual(["last: secret"]);
        const again = (await PDFDocument.load(bytes)).getForm();
        expect(again.getFields().map((field) => field.getName())).toEqual(["other", "last"]);
      });

    it("doesn't keep what was filled in on deleted pages", async () => {
      const bytes = await assemblePdf({ parts: [], title: "", pages: [original(await form(), 1)] });
      expect(await fieldsOn(bytes, 1)).toEqual(["answer: typed", "other: untouched"]);
      expect(await everythingIn(bytes)).toContain("untouched");
      expect(await everythingIn(bytes)).not.toContain("secret");
    });

    it("shows the fields of a PDF inside another one as they were filled in", async () => {
      const [big, path] = [await file([{}, {}, {}]), await form()];
      const bytes = await assemblePdf({ parts: [], title: "", pages: [1, 2, 3].map((page) => original(big, page)).concat(original(path, 1)) });
      expect((await read(bytes)).pages[3]!.text).toBe("Page 1|typed|untouched");
      expect(await everythingIn(bytes)).not.toContain("secret");
    });
  });

  it("doesn't keep pictures, tags and chapters of deleted pages", async () => {
    const pdf = await PDFDocument.load(await makePdf([{}, {}]));
    const [first, second] = pdf.getPages() as [PDFPage, PDFPage];
    const { context } = pdf;
    // Many programs give all pages one list of pictures.
    const picture = (words: string) => context.register(context.stream(`% ${words}`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
    const shared = context.register(context.obj({ XObject: { Mine: picture("needed picture"), Other: picture("secret picture") } }));
    for (const [page, name] of [[first, "Mine"], [second, "Other"]] as const) {
      page.node.set(PDFName.of("Resources"), shared);
      page.node.set(PDFName.of("Contents"), context.register(context.stream(`q /${name} Do Q`)));
    }
    const tag = context.register(context.obj({ Type: "StructElem", S: "P", Pg: second.ref, K: 0, ActualText: PDFString.of("secret tag") }));
    pdf.catalog.set(PDFName.of("StructTreeRoot"), context.register(context.obj({ Type: "StructTreeRoot", K: [tag] })));
    const [root, one, two] = [context.nextRef(), context.nextRef(), context.nextRef()];
    context.assign(root, context.obj({ Type: "Outlines", First: one, Last: two, Count: 2 }));
    context.assign(one, context.obj({ Title: PDFString.of("First chapter"), Parent: root, Next: two, Dest: [first.ref, "Fit"] }));
    context.assign(two, context.obj({ Title: PDFString.of("secret chapter"), Parent: root, Prev: one, Dest: [second.ref, "Fit"] }));
    pdf.catalog.set(PDFName.of("Outlines"), root);
    const path = await stored(await pdf.save(), 2);

    const bytes = await assemblePdf({ parts: [], title: "", pages: [original(path, 1)] });
    const everything = await everythingIn(bytes);
    expect(everything).toContain("needed picture");
    expect(everything).not.toContain("secret");
    expect((await read(bytes)).chapters).toEqual([["First chapter", 1]]);
    expect(await everythingIn(await assemblePdf({ parts: [], title: "", pages: [original(path, 1), original(path, 2)] }))).toContain("secret tag");
  });

  it("keeps the links of a PDF inside another one, and nothing of its other pages", async () => {
    const pdf = await PDFDocument.load(await makePdf([{ text: "Contents" }, { text: "Chapter" }, { text: "secret" }]));
    const refs = pdf.getPages().map(({ ref }) => ref);
    pdf.catalog.set(PDFName.of("Dests"), pdf.context.obj({ chapter: [refs[1]!, "Fit"] }));
    setLinks(pdf.getPage(0), [link(pdf, { Dest: [refs[1]!, "Fit"] }), link(pdf, { A: { S: "GoTo", D: PDFName.of("chapter") } }), link(pdf, { Dest: [refs[2]!, "Fit"] })]);
    const [small, big] = [await stored(await pdf.save(), 3), await file([{}, {}, {}, {}])];
    const bytes = await assemblePdf({ parts: [], title: "", pages: [original(big, 1), original(big, 2), original(small, 1), original(small, 2), original(big, 3), original(big, 4)] });
    const { pages } = await read(bytes);
    expect(pages[2]!.links).toEqual([4, 4, null]);
    expect(await pageCountIn(bytes)).toBe(6);
    expect((await everythingIn(bytes)).match(/secret/g)).toBeNull();
  });

  it("takes a page twice without copying the pages it leads to", async () => {
    const pdf = await PDFDocument.load(await makePdf([{}, {}]));
    setLinks(pdf.getPage(0), [link(pdf, { Dest: [pdf.getPage(1).ref, "Fit"] })]);
    const path = await stored(await pdf.save(), 2);
    const bytes = await assemblePdf({ parts: [await printed([595, 842])], title: "", pages: [original(path, 1), original(path, 1, true), original(path, 2)] });
    const { pages } = await read(bytes);
    expect(texts(pages)).toEqual(["Page 1", "Page 1|written1", "Page 2"]);
    expect(pages.map(({ links }) => links)).toEqual([[3], [3], []]);
    expect(await pageCountIn(bytes)).toBe(3);
  });
});

it("still exports text it can't make searchable, as it was printed", async () => {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const page = pdf.addPage([100, 100]);
  // A font without its widths.
  const font = context.obj({ Type: "Font", Subtype: "Type3", FirstChar: 0, FontMatrix: [0.001, 0, 0, 0.001, 0, 0], ToUnicode: context.register(context.flateStream("1 beginbfchar\n<01> <0645>\nendbfchar\nendcmap")) });
  const content = "BT\n/ReversedChars BMC\n/F4 20 Tf\n1 0 0 1 5 6 Tm\n<01> Tj\nEMC\nET";
  page.node.set(PDFName.of("Resources"), context.obj({ Font: { F4: font } }));
  page.node.set(PDFName.of("Contents"), context.register(context.flateStream(content)));
  const made = await PDFDocument.load(await assemblePdf({ parts: [await pdf.save()], title: "Test" }));
  expect(Buffer.from(decodePDFRawStream(made.getPage(0).node.lookup(PDFName.of("Contents")) as PDFRawStream).decode()).toString()).toBe(content);
});
