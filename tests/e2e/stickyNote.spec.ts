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
