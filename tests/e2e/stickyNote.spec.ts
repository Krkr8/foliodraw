import { expect, test, type Page } from "@playwright/test";
import { launchApp, tempDir } from "./app";
import { live, pagesOnDisk } from "./pages";
import { sendPointer } from "./pointer";

const shapes = (page: Page) =>
  page.evaluate(() =>
    window.__excalidraw.getSceneElements().map((element) => ({ ...element, text: element.type === "text" ? element.text : undefined, textAlign: element.type === "text" ? element.textAlign : undefined })),
  );
const types = async (page: Page) => (await shapes(page)).map(({ type }) => type);
const add = (page: Page) => page.getByRole("button", { name: "Add sticky note" }).click();
const editor = (page: Page) => page.locator("textarea.excalidraw-wysiwyg");
const undo = (page: Page) => page.getByRole("button", { name: "Undo" });

test("a note appears in the middle of the view, ready to type, and grows with its text", async () => {
  const { page, close } = await launchApp();
  await add(page);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Ask about this");
  const [before] = await shapes(page);
  const view = await page.evaluate(() => {
    const { scrollX, scrollY, zoom, width, height } = window.__excalidraw.getAppState();
    return { x: width / 2 / zoom.value - scrollX, y: height / 2 / zoom.value - scrollY };
  });
  expect(Math.abs(before!.x + before!.width / 2 - view.x)).toBeLessThan(2);
  expect(Math.abs(before!.y + before!.height / 2 - view.y)).toBeLessThan(2);
  await page.keyboard.type(" in the lecture on Tuesday, because the third equation has no source".repeat(3));
  await page.keyboard.press("Escape");
  await expect(editor(page)).toHaveCount(0);
  const [box, text] = await shapes(page);
  expect([box!.type, box!.backgroundColor, text!.type, text!.textAlign]).toEqual(["rectangle", "#ffec99", "text", "left"]);
  expect(box!.height).toBeGreaterThan(before!.height);
  expect(box!.width).toBe(before!.width);
  // An ordinary box with a label, as Excalidraw makes them.
  expect(box!.boundElements).toEqual([{ type: "text", id: text!.id }]);
  expect((text as unknown as { containerId: string }).containerId).toBe(box!.id);

  // One step back removes it, one forward brings it back.
  await undo(page).click();
  expect(await types(page)).toEqual([]);
  await expect(undo(page)).toBeDisabled();
  await page.getByRole("button", { name: "Redo" }).click();
  expect(await types(page)).toEqual(["rectangle", "text"]);
  await close();
});

for (const [how, leave] of [
  ["with Escape", (page: Page) => page.keyboard.press("Escape")],
  ["by clicking elsewhere", (page: Page) => page.mouse.click(400, 600)],
  ["for another tool", (page: Page) => page.getByTestId("toolbar-rectangle").click({ force: true })],
] as const)
  test(`an empty note disappears when it's left ${how}, and leaves nothing to undo`, async () => {
    const vault = await tempDir();
    const { page, close } = await launchApp({ vault });
    await add(page);
    await expect(editor(page)).toBeFocused();
    await expect.poll(async () => live((await pagesOnDisk(vault))[0]!).length).toBeGreaterThan(0);
    await leave(page);
    await expect(editor(page)).toHaveCount(0);
    await expect.poll(() => types(page)).toEqual([]);
    await expect(undo(page)).toBeDisabled();
    // Not on disk either.
    await page.evaluate(() => dispatchEvent(new Event("blur")));
    await expect.poll(async () => live((await pagesOnDisk(vault))[0]!)).toEqual([]);
    await close();
  });

test("five colors, and the last one is used again", async () => {
  const { page, close } = await launchApp();
  const colors = new Set<string>();
  for (const name of ["Yellow", "Green", "Blue", "Pink", "Gray"]) {
    await page.getByRole("button", { name: "Color of sticky notes" }).click();
    await page.getByRole("menuitemradio", { name }).click();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press("Escape");
    const boxes = (await shapes(page)).filter(({ type }) => type === "rectangle");
    colors.add(boxes.at(-1)!.backgroundColor);
  }
  expect(colors.size).toBe(5);
  await add(page);
  await page.keyboard.type("again");
  await page.keyboard.press("Escape");
  const boxes = (await shapes(page)).filter(({ type }) => type === "rectangle");
  expect(boxes.at(-1)!.backgroundColor).toBe(boxes.at(-2)!.backgroundColor);
  // None lies exactly on another.
  expect(new Set(boxes.map(({ x, y }) => `${x} ${y}`)).size).toBe(6);
  await close();
});

test("Arabic text starts at the right", async () => {
  const { page, close } = await launchApp();
  await add(page);
  await page.keyboard.insertText("١. ملاحظة");
  await expect(editor(page)).toHaveCSS("text-align", "right");
  await page.keyboard.press("Escape");
  expect((await shapes(page))[1]).toMatchObject({ text: "١. ملاحظة", textAlign: "right" });
  await close();
});

test("writing by hand on a new note keeps it, and doesn't lose the first stroke", async () => {
  const { page, close } = await launchApp();
  await page.keyboard.press("p");
  await add(page);
  await expect(editor(page)).toBeFocused();
  const middle = await page.evaluate(() => {
    const { offsetLeft, offsetTop, width, height } = window.__excalidraw.getAppState();
    return { x: offsetLeft + width / 2, y: offsetTop + height / 2 };
  });
  for (const [type, by] of [["down", -40], ["move", -10], ["move", 20], ["move", 40], ["up", 40]] as const) await sendPointer(page, type, { x: middle.x + by, y: middle.y + 10 });
  await expect.poll(() => types(page)).toEqual(["rectangle", "freedraw"]);
  const [box, stroke] = await shapes(page);
  expect(stroke!.width).toBeGreaterThan(60);
  expect(stroke!.x).toBeGreaterThan(box!.x);
  expect(await page.evaluate(() => window.__excalidraw.getAppState().activeTool.type)).toBe("freedraw");
  // Back to nothing in two steps, and forward again without an empty label.
  for (const expected of [["rectangle"], []]) {
    await undo(page).click();
    expect(await types(page)).toEqual(expected);
  }
  await page.getByRole("button", { name: "Redo" }).click();
  expect(await types(page)).toEqual(["rectangle"]);
  await close();
});

test("in a notebook a note goes on the page in view, also when the page is only partly in view", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 2 });
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { zoom: { value: 3 as never }, scrollX: 397, scrollY: -300 } }));
  await add(page);
  await page.keyboard.type("Here");
  await page.keyboard.press("Escape");
  await expect.poll(async () => live((await pagesOnDisk(vault))[0]!).map(({ type }) => type)).toEqual(["rectangle", "text"]);
  const [box] = live((await pagesOnDisk(vault))[0]!);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(794);
  await close();
});

// --- Writing on a note goes with it ---

/** A note at 300, 250 on the canvas with two strokes on it, and a stroke beside it. In a notebook the page begins at 0, 0. */
async function writtenNote(page: Page, y = 250) {
  await page.evaluate((y) => {
    const base = { angle: 0, strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };
    const note = { ...base, id: "note", type: "rectangle", x: 100, y, width: 220, height: 140, strokeColor: "transparent", backgroundColor: "#ffec99", fillStyle: "solid", customData: { note: true } };
    const ink = (id: string, x: number, y: number) => ({ ...base, id, type: "freedraw", x, y, width: 60, height: 24, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", simulatePressure: true, pressures: [], lastCommittedPoint: null, points: Array.from({ length: 7 }, (_, i) => [i * 10, (i % 2) * 24]) });
    window.__excalidraw.updateScene({ elements: [note, ink("one", 120, y + 30), ink("two", 200, y + 60), ink("beside", 120, y + 200)] as never, captureUpdate: "IMMEDIATELY" });
    window.__excalidraw.setActiveTool({ type: "selection" });
  }, y);
}
const placesOf = (page: Page) => page.evaluate(() => Object.fromEntries(window.__excalidraw.getSceneElements().map(({ id, x, y }) => [id, [Math.round(x), Math.round(y)]])));
const selected = (page: Page) => page.evaluate(() => Object.keys(window.__excalidraw.getAppState().selectedElementIds));
/** From one place on the canvas to another. */
async function dragOn(page: Page, from: [number, number], to: [number, number], steps = 6) {
  const places = await page.evaluate((places) => {
    const { scrollX, scrollY, zoom, offsetLeft, offsetTop } = window.__excalidraw.getAppState();
    return places.map(([x, y]) => [(x! + scrollX) * zoom.value + offsetLeft, (y! + scrollY) * zoom.value + offsetTop]);
  }, [from, to]);
  await page.mouse.move(places[0]![0]!, places[0]![1]!);
  await page.mouse.down();
  await page.mouse.move(places[1]![0]!, places[1]![1]!, { steps });
  await page.mouse.up();
}
const START = { note: [100, 250], one: [120, 280], two: [200, 310], beside: [120, 450] };
const MOVED = { note: [300, 300], one: [320, 330], two: [400, 360], beside: [120, 450] };

for (const [where, grab, steps] of [["its color", [110, 380], 6], ["the writing on it", [125, 292], 6], ["its color, with a flick", [110, 380], 1]] as const)
  test(`a note moves with the writing on it when it's dragged by ${where}, and one undo puts all back`, async () => {
    const { page, close } = await launchApp();
    await writtenNote(page);
    await dragOn(page, [...grab], [grab[0] + 200, grab[1] + 50], steps);
    await expect.poll(() => placesOf(page)).toEqual(MOVED);
    // Only the note is selected, so its handles and colors are its own.
    await expect.poll(() => selected(page)).toEqual(["note"]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => placesOf(page)).toEqual(START);
    await close();
  });

test("a stroke on a note can still be moved, erased and changed by itself", async () => {
  const { page, close } = await launchApp();
  await writtenNote(page);
  // To the right of the panel that opens for what's selected.
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { selectedElementIds: { one: true }, scrollX: 300 } }));
  await dragOn(page, [145, 292], [195, 292]); // its edges are for resizing it
  await expect.poll(() => placesOf(page)).toEqual({ ...START, one: [170, 280] });
  await page.evaluate(() => {
    window.__excalidraw.updateScene({ appState: { selectedElementIds: {} } });
    window.__excalidraw.setActiveTool({ type: "eraser" });
  });
  await dragOn(page, [250, 318], [250, 345]); // clear of the one that was moved
  await expect.poll(async () => Object.keys(await placesOf(page))).not.toContain("two"); // it's in pieces now
  expect(Object.keys(await placesOf(page))).toEqual(expect.arrayContaining(["note", "one", "beside"]));
  await close();
});

test("resizing a note leaves the writing where it is", async () => {
  const { page, close } = await launchApp();
  await writtenNote(page);
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { selectedElementIds: { note: true } } }));
  await dragOn(page, [324, 394], [424, 444]);
  await expect.poll(() => page.evaluate(() => window.__excalidraw.getSceneElements()[0]!.width)).toBeGreaterThan(280);
  expect(await placesOf(page)).toEqual(START);
  await close();
});

test("arrow keys, deleting and duplicating mean the writing on a note too", async () => {
  const { page, close } = await launchApp();
  await writtenNote(page);
  /** It takes effect a moment later, and a test is fast enough to press a key before that. */
  const select = async (id: string) => {
    await page.evaluate((id) => window.__excalidraw.updateScene({ appState: { selectedElementIds: { [id]: true } } }), id);
    await expect.poll(() => selected(page)).toEqual([id]);
  };
  await select("note");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const { note, one, beside } = await placesOf(page);
  expect(note![0]).toBeGreaterThan(100);
  expect(one![0]! - note![0]!).toBe(20);
  expect(beside).toEqual(START.beside);
  await expect.poll(() => selected(page)).toEqual(["note"]);
  await page.keyboard.press("Control+d");
  await expect.poll(() => types(page).then((all) => all.length)).toBe(7);
  await page.keyboard.press("Control+z");
  await expect.poll(() => types(page).then((all) => all.length)).toBe(4);
  await select("note");
  await page.keyboard.press("Delete");
  await expect.poll(async () => Object.keys(await placesOf(page))).toEqual(["beside"]);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => Object.keys(await placesOf(page)).length).toBe(4);
  // With the button, as on a tablet.
  await select("note");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(async () => Object.keys(await placesOf(page))).toEqual(["beside"]);
  await close();
});

test("cutting and copying a note mean the writing on it too", async () => {
  test.skip(process.platform === "win32", "test windows share the clipboard with whoever uses the computer");
  const { app, page, close } = await launchApp();
  await writtenNote(page);
  const select = async () => {
    await page.evaluate(() => window.__excalidraw.updateScene({ appState: { selectedElementIds: {} } }));
    await dragOn(page, [310, 380], [310, 380], 1);
    await expect.poll(() => selected(page)).toEqual(["note"]);
  };
  const count = () => types(page).then((all) => all.length);
  /** It gets there a moment later. */
  const onClipboard = () => expect.poll(() => app.evaluate(async ({ clipboard }) => (await clipboard.readText()).split('"freedraw"').length - 1)).toBe(2);
  await select();
  await page.keyboard.press("Control+c");
  await onClipboard();
  await page.keyboard.press("Control+v");
  await expect.poll(count).toBe(7);
  await page.keyboard.press("Control+z");
  await expect.poll(count).toBe(4);
  await select();
  await page.keyboard.press("Control+x");
  await expect.poll(async () => Object.keys(await placesOf(page))).toEqual(["beside"]);
  await onClipboard();
  await page.keyboard.press("Control+v");
  await expect.poll(() => types(page)).toEqual(["freedraw", "rectangle", "freedraw", "freedraw"]);
  await close();
});

test("tapping a stroke on a note selects that stroke, also with a hand that isn't quite still", async () => {
  const { page, close } = await launchApp();
  await writtenNote(page);
  // To the right of the panel that opens for what's selected.
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { scrollX: 300 } }));
  for (const by of [0, 1, 3]) {
    await page.evaluate(() => window.__excalidraw.updateScene({ appState: { selectedElementIds: {} } }));
    const { one } = await placesOf(page);
    await dragOn(page, [one![0]! + 5, one![1]! + 12], [one![0]! + 5 + by, one![1]! + 12], 1);
    await page.waitForTimeout(100);
    expect(await selected(page)).toEqual(["one"]);
    expect((await placesOf(page)).note).toEqual(START.note);
  }
  await page.keyboard.press("Delete");
  await expect.poll(async () => Object.keys(await placesOf(page))).toEqual(["note", "two", "beside"]);
  await close();
});

test("a grouped note that's dragged by its writing takes the group along", async () => {
  const { page, close } = await launchApp();
  await writtenNote(page);
  await page.evaluate(() => {
    const api = window.__excalidraw;
    api.updateScene({ elements: api.getSceneElements().map((element) => (["note", "beside"].includes(element.id) ? { ...element, groupIds: ["group"], version: 2, versionNonce: 2 } : element)) });
  });
  await dragOn(page, [125, 292], [325, 342]);
  await expect.poll(() => placesOf(page)).toEqual({ ...MOVED, beside: [320, 500] });
  await expect.poll(async () => (await selected(page)).sort()).toEqual(["beside", "note"]);
  await close();
});

test("a note dragged to the next page takes its writing there, also in the files", async () => {
  const vault = await tempDir();
  const { page, close } = await launchApp({ vault, notebook: 2 });
  await page.evaluate(() => window.__excalidraw.updateScene({ appState: { zoom: { value: 0.4 as never }, scrollY: 200 } }));
  await page.waitForTimeout(300);
  const ids = async () => (await pagesOnDisk(vault)).map((each) => live(each).map(({ id }) => id).sort());
  await writtenNote(page);
  await expect.poll(ids).toEqual([["beside", "note", "one", "two"], []]);
  await dragOn(page, [110, 380], [110, 1580]);
  await expect.poll(ids).toEqual([["beside"], ["note", "one", "two"]]);
  await close();
});
