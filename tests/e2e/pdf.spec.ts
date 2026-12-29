import { expect, test, type Page } from "@playwright/test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Vault } from "../../src/main/vault/vault";
import { createNotebook, launchApp, tempDir } from "./app";
import { exportAs, readPdf } from "./exporting";
import { goTo, onScreen, stroke } from "./pages";

async function write(page: Page, number: number, text: string, y = 200) {
  await page.keyboard.press("t");
  const at = await onScreen(page, number, 300, y);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
}

test("a notebook becomes a PDF with its pages, their text and their paper", async () => {
  const launched = await launchApp({ notebook: 3 });
  const { page } = launched;
  await write(page, 1, "Hello");
  await write(page, 1, "مرحبا", 400);
  await goTo(page, 2);
  await write(page, 2, "Zebra quiz"); // other letters than on page 1
  await page.evaluate(async () => {
    const { vault } = window.folio;
    const { pages } = await vault.open("Test.folio");
    await vault.addPage("Test.folio", pages[2]!.id, { size: { width: 1056, height: 816 } });
    dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("toolbar", { name: "Pages" })).toHaveAttribute("data-page", "2 / 4");

  const file = await exportAs(launched, "PDF");
  expect(file.fileName).toBe("Test.pdf");
  const pdf = await readPdf(file);
  expect(pdf.sizes).toEqual([[596, 842], [596, 842], [596, 842], [792, 612]].map(([w, h]) => [expect.closeTo(w!, -0.5), expect.closeTo(h!, -0.5)]));
  expect(pdf.title).toBe("Test");
  expect(pdf.text[0]).toContain("Hello");
  // PDFs may hold Arabic letters in either order and in the shapes they were drawn with.
  const letters = [...pdf.text[0]!.normalize("NFKC")].filter((letter) => /[\u0600-\u06ff]/.test(letter)).sort();
  expect(letters).toEqual([..."مرحبا"].sort());
  expect(pdf.text.slice(1)).toEqual(["Zebra quiz", "", ""]);
  expect(pdf.drawn[2]).toBeGreaterThan(2);

  const plain = await readPdf(await exportAs(launched, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck()));
  expect(plain.sizes).toHaveLength(4);
  expect(plain.drawn[2]).toBeLessThan(pdf.drawn[2]!);
  expect(plain.text).toEqual(pdf.text);

  const one = await readPdf(await exportAs(launched, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Only page 2" }).check()));
  expect(one.text).toEqual(["Zebra quiz"]);
  await launched.close();
});

test("shapes that reach over a page's edge are cut off there", async () => {
  const launched = await launchApp({ notebook: 1 });
  const { page } = launched;
  await stroke(page, 1, [600, 300], [860, 300]);
  const file = await exportAs(launched, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck());
  const pdf = await readPdf(file);
  expect(pdf.sizes).toHaveLength(1);
  expect(pdf.sizes[0]![0]).toBeLessThan(600);
  const svg = (await exportAs(launched, "SVG image", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck())).toString();
  expect(svg).toMatch(/<svg [^>]*width="794" height="1123"/);
  await launched.close();
});

test("the page in view can be exported as a picture", async () => {
  const launched = await launchApp({ notebook: 2 });
  const { page } = launched;
  await goTo(page, 2);
  await stroke(page, 2, [200, 300], [400, 300]);
  await write(page, 2, "Hello مرحبا");
  const png = await exportAs(launched, "PNG image");
  expect(png.fileName).toBe("Test, page 2.png");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([794 * 2, 1123 * 2]);
  /** How many dark pixels there are around these places of the page. */
  const ink = (picture: Buffer) =>
    page.evaluate(async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const count = (x: number, y: number, width: number, height: number) => {
        const { data } = context.getImageData(x * 2, y * 2, width * 2, height * 2);
        return data.filter((_, i) => i % 4 === 0 && data[i]! < 80 && data[i + 3]! > 200).length;
      };
      return { upperHalf: count(190, 285, 220, 15), lowerHalf: count(190, 300, 220, 15), text: count(280, 180, 200, 60), elsewhere: count(0, 400, 794, 700) };
    }, [...picture]);
  const { upperHalf, lowerHalf, text, elsewhere } = await ink(png);
  expect(upperHalf).toBeGreaterThan(1000);
  expect(lowerHalf / upperHalf).toBeCloseTo(1, 0.5); // the line is the lowest shape, and as thick as any other
  expect(text).toBeGreaterThan(300);
  expect(elsewhere).toBe(0);
  const plain = await exportAs(launched, "PNG image", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck());
  expect(plain.equals(png)).toBe(false);
  const drawing = JSON.parse((await exportAs(launched, "Excalidraw file")).toString());
  expect(drawing.elements).toHaveLength(2);
  expect(drawing.elements[0].x).toBeCloseTo(200, 0);
  await launched.close();
});

const text = (id: string, content: string, x: number, y: number, more = {}) => ({
  ...{ id, type: "text", x, y, width: 200, height: 35, angle: 0, text: content, originalText: content, fontSize: 28, fontFamily: 5, textAlign: "left", verticalAlign: "top", lineHeight: 1.25 },
  ...{ strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, ...more },
});

test("a long notebook keeps its order, everything that's on its pages, and says which page can't be read", async () => {
  const [vaultFolder, userData] = [await tempDir(), await tempDir()];
  const vault = new Vault(vaultFolder, "test-device");
  const path = await createNotebook(vault, "Long", 45);
  const { pages } = await vault.open(path);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");
  await vault.addAsset(path, "picture", "image/png", png);
  for (const [i, { id }] of pages.entries()) {
    const { page, rev } = await vault.readPage(path, id);
    // A copied page has the same ids; what they stand for may differ by now.
    const frame = { ...text("frame", "", 100, 100 + i * 10), type: "frame", name: "Part", width: 400, height: 300 };
    const image = { ...text("image", "", 150, 500), type: "image", fileId: "picture", status: "saved", scale: [1, 1], width: 100 + i, height: 100 };
    const elements = [text("a", `Number ${i + 1}`, 120, 200 + i * 8, { frameId: "frame" }), frame, ...(i < 3 ? [image] : [])];
    await vault.writePage(path, { ...page, elements } as never, rev);
  }
  // Its details at the start can still be read, but not the rest, and there's no earlier version.
  await vault.idle();
  await rm(join(vaultFolder, ".foliodraw", "history", pages[29]!.id), { recursive: true });
  const broken = join(vaultFolder, path, "pages", `${pages[29]!.id}.json`);
  const whole = await readFile(broken, "utf8");
  await writeFile(broken, whole.slice(0, whole.indexOf('"elements"') + 20));
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault: vaultFolder, recent: [path] }));

  const launched = await launchApp({ userData });
  const dialog = launched.page.getByRole("dialog", { name: "Export" });
  const seen = expect(dialog).toContainText("Page 30 can't be read, so it's empty in the PDF.", { timeout: 15_000 }).then(() => dialog.getByRole("button", { name: "Close" }).click());
  const [file] = await Promise.all([exportAs(launched, "PDF"), seen]);
  const pdf = await readPdf(file);
  expect(pdf.sizes).toHaveLength(45);
  expect(pdf.text).toEqual(pages.map((_, i) => (i === 29 ? "" : `Number ${i + 1}Part`)));
  expect(pdf.images.slice(0, 5)).toEqual([1, 1, 1, 0, 0]);
  await launched.close();
});

test("what's on the screen is in the PDF: right-aligned Arabic, frames, and shapes across two pages", async () => {
  const [vaultFolder, userData] = [await tempDir(), await tempDir()];
  const vault = new Vault(vaultFolder, "test-device");
  const path = await createNotebook(vault, "Test", 3);
  const { pages } = await vault.open(path);
  const put = async (index: number, elements: object[]) => {
    const { page, rev } = await vault.readPage(path, pages[index]!.id);
    await vault.writePage(path, { ...page, elements } as never, rev);
  };
  const box = (id: string, x: number, y: number, width: number, height: number, more = {}) => ({ ...text(id, "", x, y), type: "rectangle", width, height, roundness: null, backgroundColor: "#e03131", strokeColor: "#e03131", roughness: 0, ...more });
  await put(0, [
    text("a", "الدرس الأول", 500, 100, { textAlign: "right", width: 200 }),
    text("b", "الدرس الثاني", 100, 100, { width: 200 }),
    text("frame", "", 100, 300, { type: "frame", name: "Part", width: 100, height: 100 }),
    box("inside", 150, 320, 200, 40, { frameId: "frame" }),
    text("across", "Both\nBoth\nBoth", 300, 1040, { fontSize: 40, height: 150 }),
    box("tall", 400, 1000, 100, 240),
  ]);
  await put(1, [box("across", 600, 500, 50, 50), box("beside", 900, 500, 50, 50)]);
  await writeFile(join(userData, "settings.json"), JSON.stringify({ vault: vaultFolder, recent: [path] }));
  const launched = await launchApp({ userData });
  const { page } = launched;
  const dialog = page.getByRole("dialog", { name: "Export" });
  const noted = expect(dialog).toContainText("beside the paper of page 2", { timeout: 15_000 }).then(() => dialog.getByRole("button", { name: "Close" }).click());
  const [file] = await Promise.all([exportAs(launched, "PDF", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck()), noted]);
  const pdf = await readPdf(file);
  expect(pdf.text.map((text) => text.includes("Both"))).toEqual([true, true, false]);

  // The picture of a page is made the same way, and can be measured.
  const svg = (await exportAs(launched, "SVG image", (dialog) => dialog.getByRole("checkbox", { name: "Paper" }).uncheck())).toString();
  const ink = await page.evaluate(async (svg) => {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;z-index:-1";
    host.innerHTML = svg;
    document.body.append(host);
    await document.fonts.ready;
    const place = (element: Element) => {
      const { left, right } = element.getBoundingClientRect();
      return [Math.round(left), Math.round(right)];
    };
    const texts = [...host.querySelectorAll("text")].filter((text) => text.textContent!.startsWith("الدرس")).map(place);
    const clipped = [...host.querySelectorAll("[clip-path]")].map((element) => getComputedStyle(element).clipPath).filter((value) => value !== "none").length;
    host.remove();
    return { texts, clipped };
  }, svg);
  expect(ink.clipped).toBeGreaterThan(0);
  const [right, left] = ink.texts as [[number, number], [number, number]];
  expect(Math.abs(right[1] - 700)).toBeLessThan(12); // ends at the right edge of its box
  expect(right[0]).toBeGreaterThan(500);
  expect(Math.abs(left[0] - 100)).toBeLessThan(12);
  await launched.close();
});

test("each page is printed on exactly one page, whatever its size", async () => {
  const launched = await launchApp({ notebook: 1 });
  const sizes = [[794, 1123], [33, 33], [1123, 794], [523.4, 901.7], [101, 5000], [19200, 19200], [559, 794], [817, 1057], [612.5, 791.5]] as const;
  const bytes = await launched.page.evaluate(async (sizes) => {
    const pages = sizes.map(([width, height], i) => ({ size: { width, height }, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><text x="0" y="20">${i}</text></svg>` }));
    return [...(await window.folio.pdf.print(pages))];
  }, sizes);
  const pdf = await readPdf(Buffer.from(bytes));
  expect(pdf.text).toEqual(sizes.map((_, i) => `${i}`));
  for (const [i, [width, height]] of sizes.entries()) {
    expect(Math.abs(pdf.sizes[i]![0] - width * 0.75)).toBeLessThanOrEqual(1);
    expect(Math.abs(pdf.sizes[i]![1] - height * 0.75)).toBeLessThanOrEqual(1);
  }
  await launched.close();
});

test("dots are filled shapes, because Edge doesn't show lines without a length", async () => {
  const launched = await launchApp({ notebook: 1 });
  await launched.page.evaluate(() => window.folio.vault.changeNotebook("Test.folio", { paper: "dots" }).then(() => dispatchEvent(new Event("focus"))));
  await expect(async () => expect((await exportAs(launched, "SVG image")).toString()).toContain("#a9b6d0")).toPass();
  const svg = (await exportAs(launched, "SVG image")).toString();
  const [dots] = svg.match(/<path [^>]*#a9b6d0[^>]*>/)!;
  expect(dots).toContain('fill="#a9b6d0"');
  expect(dots).not.toContain("stroke");
  expect(dots.match(/M/g)!.length).toBeGreaterThan(2000);
  const pdf = await exportAs(launched, "PDF");
  expect(pdf.length).toBeLessThan(100_000);
  await launched.close();
});

test("a long export shows how far it is and can be stopped", async () => {
  const launched = await launchApp({ notebook: 60 });
  const { page } = launched;
  await page.getByTestId("main-menu-trigger").click();
  await page.getByText("Export…").click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("status")).toContainText(/Page \d+ of 60/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // The hidden window it was printed in is gone.
  await expect.poll(() => launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await launched.close();
});

test("printing can't reach the internet or run scripts", async () => {
  const launched = await launchApp({ notebook: 1 });
  const { app, page } = launched;
  await app.evaluate(({ session }) => {
    (globalThis as any).asked = [];
    session.fromPartition("print").webRequest.onSendHeaders((details) => void (globalThis as any).asked.push(details.url));
  });
  const bytes = await page.evaluate(async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><image href="https://example.com/a.png" width="10" height="10"/><script>document.body.innerHTML = ""</script><text x="10" y="50">kept</text></svg>`;
    return [...(await window.folio.pdf.print([{ svg, size: { width: 100, height: 100 } }]))];
  });
  expect((await readPdf(Buffer.from(bytes))).text).toEqual(["kept"]);
  expect((await app.evaluate(() => (globalThis as any).asked as string[])).filter((url) => url.startsWith("http"))).toEqual([]);
  await launched.close();
});
