import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { generateKeyBetween } from "fractional-indexing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPageStore, type PageSession, type PageStore } from "../../src/renderer/notebook/pageStore";
import { layout, type Slot } from "../../src/shared/strip";
import type { PageHead } from "../../src/shared/types";

// Excalidraw itself needs a browser.
vi.mock("@excalidraw/excalidraw", () => ({
  CaptureUpdateAction: { NEVER: "NEVER", IMMEDIATELY: "IMMEDIATELY", EVENTUALLY: "EVENTUALLY" },
  hashElementsVersion: (elements: ExcalidrawElement[]) => elements.reduce((hash, e) => (hash * 33 + e.versionNonce) | 0, 7),
  getCommonBounds: () => [0, 0, 100, 100],
}));

const STEP = 1123 + 24;
const head = (id: string): PageHead => ({ format: 1, id, docId: "d", position: { v: id, n: 1, d: "a" }, deleted: { v: false, n: 1, d: "a" } });
let nonce = 1;
const shape = (id: string, x = 0, y = 0, extra: object = {}) =>
  ({ id, type: "rectangle", x, y, width: 100, height: 100, angle: 0, index: null, isDeleted: false, version: 1, versionNonce: nonce++, containerId: null, frameId: null, boundElements: null, ...extra }) as unknown as ExcalidrawElement;

/** The parts of Excalidraw the store uses. */
function fakeCanvas() {
  let elements: readonly ExcalidrawElement[] = [];
  let state = { newElement: null as ExcalidrawElement | null, selectedElementsAreBeingDragged: false, selectedElementIds: {}, scrollY: 0, viewBackgroundColor: "transparent", scrollX: 0, width: 1000, height: 800, zoom: { value: 1 }, tool: "selection" };
  const first = state;
  /** Excalidraw's undo keeps every shape that ever was on the canvas. */
  const remembered = new Set<string>();
  const clear = vi.fn();
  const updates: string[] = [];
  const api = {
    getSceneElementsIncludingDeleted: () => elements,
    getAppState: () => state,
    getFiles: () => ({}),
    addFiles: () => {},
    history: { clear },
    resetScene() {
      elements = [];
      state = first;
      remembered.clear();
      clear();
    },
    updateScene: ({ elements: next, appState, captureUpdate }: { elements?: readonly ExcalidrawElement[]; appState?: object; captureUpdate?: string }) => {
      if (next) {
        // Excalidraw would number these again, and count that as a change.
        let last = "";
        for (const { index, id } of next) {
          if (!index || index <= last) throw new Error(`bad order key for ${id}: ${last} ${index}`);
          last = index;
          remembered.add(id);
        }
        elements = next;
        updates.push(captureUpdate!);
      }
      state = { ...state, ...appState };
    },
  };
  return {
    api: api as unknown as ExcalidrawImperativeAPI,
    clear,
    updates,
    remembered,
    get elements() {
      return elements;
    },
    get state() {
      return state;
    },
    setState: (changes: Partial<typeof state>) => void (state = { ...state, ...changes }),
    /** What a person does: changes some shapes and tells the store. */
    set(next: readonly ExcalidrawElement[]) {
      elements = next;
    },
  };
}

interface FakeSession extends PageSession {
  saved: ExcalidrawElement[][];
  current: readonly ExcalidrawElement[];
  order: string[];
}

let canvas: ReturnType<typeof fakeCanvas>;
let store: PageStore;
let slots: Slot[];
let sessions: Map<string, FakeSession>;
let onDisk: Record<string, ExcalidrawElement[]>;
let closed: string[];
let broken = true;

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i).padStart(3, "0")}`);
/** Shows these pages, as if the window were exactly over them. */
const look = (from: number, to = from) => store.show({ top: from * STEP + 10, bottom: to * STEP + 1000 });
const live = (page: string) => sessions.get(page)!.current.filter((e) => !e.isDeleted).map((e) => e.id);
const onCanvas = (id: string) => canvas.elements.find((e) => e.id === id)!;
/** Changes a shape on the canvas as Excalidraw does. */
const change = (id: string, changes: object) => {
  canvas.set(canvas.elements.map((e) => (e.id === id ? { ...e, ...changes, version: e.version + 1, versionNonce: nonce++ } : e)));
  notify();
};
const draw = (element: ExcalidrawElement) => {
  canvas.set([...canvas.elements, { ...element, index: generateKeyBetween(canvas.elements.at(-1)?.index, null) as never }]);
  notify();
};
const notify = () => {
  store.changed(canvas.elements, canvas.state as never);
  store.sync();
};

/** Pages that may not be loaded now. */
let notNow = new Set<string>();
function start(count: number, disk: Record<string, ExcalidrawElement[]> = {}) {
  slots = layout(ids(count).map(head));
  onDisk = disk;
  sessions = new Map();
  closed = [];
  canvas = fakeCanvas();
  store = createPageStore({
    api: canvas.api,
    slots,
    mayLoad: (id) => !notNow.has(id),
    async load(id) {
      if (id === "broken" && broken) throw new Error("damaged");
      const session: FakeSession = {
        saved: [],
        order: [],
        current: onDisk[id] ?? [],
        shapes: () => (onDisk[id] ?? []).filter((e) => !e.isDeleted),
        everything: () => session.current,
        changed(elements) {
          const now = new Set(elements.map((e) => e.id));
          session.current = [...elements, ...session.current.filter((e) => !now.has(e.id)).map((e) => (e.isDeleted ? e : { ...e, isDeleted: true, version: e.version + 1 }))];
          session.saved.push([...session.current]);
          onDisk[id] = [...session.current];
        },
        attach: () => {},
        detach: () => void closed.push(id),
        saveAfter: (other: PageSession) => void session.order.push([...sessions].find(([, s]) => s === other)![0]),
        loadImages: async () => [],
        flush: async () => {},
      };
      sessions.set(id, session);
      return session;
    },
  });
}

beforeEach(() => {
  nonce = 1;
  notNow = new Set();
  broken = true;
});

describe("loading", () => {
  it("shows the pages in view and two on each side, at their place", async () => {
    start(20, { p005: [shape("a", 10, 20)] });
    await look(5, 6);
    expect(store.loaded()).toEqual(ids(20).slice(3, 9));
    expect(onCanvas("a")).toMatchObject({ x: 10 - 397, y: 20 + 5 * STEP, version: 1 });
    expect(new Set(canvas.updates)).toEqual(new Set(["NEVER"]));
    notify();
    expect([...sessions.values()].flatMap((session) => session.saved)).toEqual([]);
  });
  it("starts with the page in the middle", async () => {
    start(20);
    await look(9);
    expect([...sessions.keys()][0]).toBe("p009");
  });
  it("leaves out pages that may not be loaded now, and loads them when they may", async () => {
    start(20);
    notNow = new Set(["p005", "p006"]);
    await look(5);
    expect(store.loaded()).toEqual(["p003", "p004", "p007"]);
    expect(store.tooMuch).toBe(false);
    notNow = new Set();
    await look(5);
    expect(store.loaded()).toEqual(["p003", "p004", "p005", "p006", "p007"]);
  });
  it("unloads nothing while there's room", async () => {
    start(20);
    await look(0);
    await look(10);
    expect(store.loaded()).toHaveLength(3 + 5);
    expect(closed).toEqual([]);
  });
  it("unloads pages out of reach when there are many shapes", async () => {
    const full = Object.fromEntries(ids(20).map((id) => [id, Array.from({ length: 1000 }, (_, i) => shape(`${id}-${i}`))]));
    start(20, full);
    await look(0);
    await look(5);
    expect(store.loaded()).toEqual(ids(20).slice(3, 8));
    expect(closed.sort()).toEqual(ids(20).slice(0, 3));
    expect(canvas.clear).not.toHaveBeenCalled();
  });
  it("keeps a page that can still be undone, until there's no other way", async () => {
    const full = Object.fromEntries(ids(30).map((id) => [id, Array.from({ length: 1000 }, (_, i) => shape(`${id}-${i}`))]));
    start(30, full);
    await look(0);
    change("p001-5", { x: 5 });
    await look(10);
    await look(15);
    expect(store.loaded()).toContain("p001");
    expect(store.loaded()).not.toContain("p000");
    expect(canvas.clear).not.toHaveBeenCalled();
    for (const id of store.loaded()) change(`${id}-1`, { x: 5 });
    await look(25);
    expect(canvas.clear).toHaveBeenCalled();
    expect(store.loaded()).not.toContain("p001");
    expect(canvas.elements.length).toBeLessThanOrEqual(8000);
  });
  describe("a shape put on a page that isn't loaded", () => {
    const settled = () => new Promise((done) => setTimeout(done, 20));
    const begin = async () => {
      start(20, { p005: [shape("a", 100, 100)], p012: [shape("there")] });
      await look(5);
      expect(store.loaded()).not.toContain("p012");
      change("a", { y: onCanvas("a").y + 7 * STEP });
    };
    it("makes that page load, and goes there", async () => {
      await begin();
      await settled();
      expect(live("p012").sort()).toEqual(["a", "there"]);
      expect(live("p005")).toEqual([]);
      expect(sessions.get("p012")!.current.find(({ id }) => id === "a")).toMatchObject({ x: 100, y: 100 });
    });
    it("lies on top of what's there, also if it was still being drawn when that page came", async () => {
      for (const isUnfinished of [false, true]) {
        start(20, { p012: [shape("note"), shape("there")] });
        await look(5);
        const stroke = shape("s", 0, 12 * STEP + 50);
        if (isUnfinished) canvas.setState({ newElement: stroke });
        draw(stroke);
        const drawn = onCanvas("s");
        await look(12);
        await settled();
        if (isUnfinished) {
          expect(onCanvas("s")).toBe(drawn); // Excalidraw is still adding points to it
          canvas.setState({ newElement: null });
        }
        notify();
        expect(canvas.elements.map(({ id }) => id)).toEqual(["note", "there", "s"]);
        expect(live("p012")).toEqual(["note", "there", "s"]);
        const { index } = sessions.get("p012")!.current.find(({ id }) => id === "s")!;
        expect(index! > sessions.get("p012")!.current.find(({ id }) => id === "there")!.index!).toBe(true);
      }
    });
    it("keeps its place among the others when it's put back where it was", async () => {
      start(20, { p005: [shape("back", 0, 100), shape("text", 0, 100)], p012: [shape("there")] });
      await look(5);
      canvas.setState({ selectedElementsAreBeingDragged: true });
      change("back", { y: onCanvas("back").y + 7 * STEP });
      await look(12);
      change("back", { y: onCanvas("back").y - 7 * STEP });
      canvas.setState({ selectedElementsAreBeingDragged: false });
      notify();
      expect(live("p005")).toEqual(["back", "text"]);
    });
    it("goes there before pages move", async () => {
      await begin();
      const [first, ...rest] = ids(20);
      await store.rearrange(layout([...rest, first!].map(head)), "p005");
      await settled();
      expect(live("p012").sort()).toEqual(["a", "there"]);
      expect(live("p005")).toEqual([]);
    });
    it("goes there after the notebook was closed and opened again", async () => {
      await begin();
      store.close();
      expect(live("p007")).toEqual(["a"]); // the nearest page that was loaded
      const disk = onDisk;
      start(20, disk);
      await look(5);
      await settled();
      expect(live("p012").sort()).toEqual(["a", "there"]);
    });
    it("stays with the nearest one if that page can't be read", async () => {
      start(3, { p000: [shape("a", 100, 100)] });
      slots = layout(["p000", "p001", "p002", "p003", "p004", "broken"].map(head));
      await store.rearrange(slots);
      await look(0);
      change("a", { y: onCanvas("a").y + 5 * STEP });
      await settled();
      expect(store.failed.has("broken")).toBe(true);
      expect([...sessions.keys()].flatMap((id) => live(id))).toEqual(["a"]);
    });
  });
  it("tries a page again that couldn't be read", async () => {
    start(3);
    slots = layout(["p000", "broken", "p002"].map(head));
    await store.rearrange(slots);
    await look(0, 2);
    broken = false;
    await store.retry(["p000", "broken"]);
    expect(store.loaded()).toEqual(["p000", "broken", "p002"]);
    expect(store.failed.size).toBe(0);
  });
  it("puts everything back when another drawing replaces the canvas", async () => {
    start(3, { p000: [shape("a", 10, 10), shape("b", 20, 20)], p001: [shape("c")] });
    await look(0, 1);
    for (const drawing of [[], [shape("a", 500, 500), shape("new", 600, 600)]]) {
      canvas.set(drawing.map((element, i) => ({ ...element, index: `a${i}` }) as never));
      notify();
      expect(live("p000")).toEqual(expect.arrayContaining(["a", "b"]));
      expect(onCanvas("a")).toMatchObject({ x: 10 - 397, y: 10 });
      expect(live("p001")).toContain("c");
      expect(canvas.clear).toHaveBeenCalled();
    }
    expect([...live("p000"), ...live("p001"), ...live("p002")]).toHaveLength(3 + 2);
  });
  describe("on a long way", () => {
    const full = () => Object.fromEntries(ids(80).map((id) => [id, Array.from({ length: 1000 }, (_, i) => shape(`${id}-${i}`))]));
    const goOver = async (from: number, to: number) => {
      for (let page = from; page <= to; page += 4) await look(page);
    };
    it("forgets the pages that left, and nobody notices", async () => {
      start(80, full());
      canvas.setState({ tool: "freedraw", scrollY: -5 });
      await goOver(0, 40);
      expect(canvas.remembered.size).toBeLessThan(20_000);
      expect(canvas.state).toMatchObject({ tool: "freedraw", scrollY: -5 });
      expect(store.loaded()).toEqual(ids(80).slice(38, 43));
      expect(canvas.elements).toHaveLength(5000);
      notify();
      expect([...sessions.values()].flatMap((session) => session.saved)).toEqual([]);
    });
    it("waits while someone draws", async () => {
      start(80, full());
      canvas.setState({ newElement: shape("new") });
      await goOver(0, 40);
      expect(canvas.clear).not.toHaveBeenCalled();
      canvas.setState({ newElement: null });
      await look(44);
      expect(canvas.remembered.size).toBeLessThan(20_000);
    });
    it("keeps undo, but not forever", async () => {
      start(80, full());
      await look(0);
      change("p000-5", { x: 5 });
      await goOver(4, 28);
      expect(canvas.clear).not.toHaveBeenCalled();
      expect(store.loaded()).toContain("p000");
      await goOver(32, 72);
      expect(canvas.clear).toHaveBeenCalled();
      expect(canvas.remembered.size).toBeLessThan(50_000);
    });
  });
  it("leaves out pages in view rather than freezing, and says so", async () => {
    const huge = Object.fromEntries(ids(9).map((id) => [id, Array.from({ length: 3000 }, (_, i) => shape(`${id}-${i}`))]));
    start(9, huge);
    await look(0, 8);
    expect(store.loaded()).toContain("p004");
    expect(store.loaded().length).toBeLessThan(9);
    expect(store.tooMuch).toBe(true);
    await look(0);
    expect(store.loaded()).toContain("p000");
  });
  it("goes on without a page that can't be read", async () => {
    start(3);
    slots = layout(["p000", "broken", "p002"].map(head));
    await store.rearrange(slots);
    await look(0, 2);
    expect(store.loaded()).toEqual(["p000", "p002"]);
    expect([...store.failed]).toEqual(["broken"]);
  });
});

describe("saving", () => {
  it("saves only the page that changed", async () => {
    start(3, { p000: [shape("a")], p001: [shape("b")] });
    await look(0, 2);
    change("b", { x: -300 });
    expect(sessions.get("p000")!.saved).toEqual([]);
    expect(sessions.get("p001")!.saved).toHaveLength(1);
    expect(sessions.get("p001")!.current[0]).toMatchObject({ id: "b", x: 97, y: 0, version: 2 });
    draw(shape("c", 0, 2 * STEP + 30));
    expect(live("p002")).toEqual(["c"]);
    expect(sessions.get("p002")!.current[0]).toMatchObject({ x: 397, y: 30 });
  });
  it("moves a shape to another page and back", async () => {
    start(2, { p000: [shape("a", 0, 100, { version: 7 })] });
    await look(0, 1);
    const { y } = onCanvas("a");
    change("a", { y: y + STEP });
    expect(live("p000")).toEqual([]);
    expect(sessions.get("p000")!.current).toMatchObject([{ id: "a", isDeleted: true }]);
    expect(sessions.get("p001")!.current).toMatchObject([{ id: "a", isDeleted: false, y: 100 }]);
    expect(sessions.get("p000")!.order).toEqual(["p001"]); // the page it went to is saved first
    change("a", { y });
    expect([live("p000"), live("p001")]).toEqual([["a"], []]);
    const [there] = sessions.get("p000")!.saved[0]!;
    expect(sessions.get("p000")!.current[0]!.version).toBeGreaterThan(there!.version); // newer than its deletion
  });
  it("marks a deleted shape on its own page", async () => {
    start(2, { p001: [shape("a")] });
    await look(0, 1);
    change("a", { isDeleted: true });
    expect(sessions.get("p001")!.current).toMatchObject([{ id: "a", isDeleted: true }]);
    change("a", { isDeleted: false });
    expect(live("p001")).toEqual(["a"]);
  });
  it("lets a shape change its page only when it's let go", async () => {
    start(3, { p000: [shape("a")] });
    await look(0, 2);
    canvas.setState({ selectedElementsAreBeingDragged: true });
    change("a", { y: STEP + 100 });
    expect(live("p000")).toEqual(["a"]);
    change("a", { y: 2 * STEP + 100 });
    canvas.setState({ selectedElementsAreBeingDragged: false });
    notify();
    expect([live("p000"), live("p001"), live("p002")]).toEqual([[], [], ["a"]]);
    expect(sessions.get("p001")!.saved).toEqual([]);
  });
  it("waits for a stroke to be finished", async () => {
    start(2);
    await look(0, 1);
    const stroke = shape("s", 0, 50);
    canvas.setState({ newElement: stroke });
    draw(stroke);
    expect(sessions.get("p000")!.saved).toEqual([]);
    canvas.setState({ newElement: null });
    notify();
    expect(live("p000")).toEqual(["s"]);
  });
  it("keeps a shape where it is until its new page is loaded", async () => {
    start(20, { p000: [shape("a")] });
    await look(0);
    change("a", { y: 9 * STEP + 100 });
    expect(live("p000")).toEqual([]);
    expect(live("p002")).toEqual(["a"]); // the nearest one that's loaded
    await look(9);
    store.sync();
    expect(live("p002")).toEqual([]);
    expect(live("p009")).toEqual(["a"]);
  });
  it("keeps the order of a page's shapes", async () => {
    start(2, { p000: [shape("a", 0, 0, { index: "a0" }), shape("b", 0, 0, { index: "a1" })], p001: [shape("c", 0, 0, { index: "a0" })] });
    await look(0, 1);
    draw(shape("d", 0, 10));
    const page = sessions.get("p000")!.current;
    expect(page.map((e) => e.id)).toEqual(["a", "b", "d"]);
    expect(page.map((e) => e.index)).toEqual([...page.map((e) => e.index!)].sort());
    expect(page.slice(0, 2)).toMatchObject([{ index: "a0", version: 1 }, { index: "a1", version: 1 }]);
  });
});

it("doesn't lose what Excalidraw hasn't reported yet", async () => {
  start(20, { p000: [shape("a")] });
  await look(0);
  canvas.set([...canvas.elements, shape("new", 0, 50, { index: "a5" })]);
  await look(5); // puts more pages on the canvas
  expect(onCanvas("new")).toBeDefined();
  canvas.set(canvas.elements.map((e) => (e.id === "a" ? { ...e, x: 7, version: 2, versionNonce: nonce++ } : e)));
  store.close();
  expect(live("p000")).toEqual(["a", "new"]);
  expect(sessions.get("p000")!.current[0]).toMatchObject({ version: 2 });
});

describe("two pages with the same shape", () => {
  it("keeps both", async () => {
    const box = shape("box", 0, 0, { boundElements: [{ type: "text", id: "label" }] });
    const label = shape("label", 0, 0, { type: "text", containerId: "box" });
    start(2, { p000: [box, label], p001: [box, label] });
    await look(0);
    store.sync();
    expect(canvas.elements).toHaveLength(4);
    expect(new Set(canvas.elements.map((e) => e.id)).size).toBe(4);
    const again = [...sessions.values()].find((session) => session.saved.length)!;
    const [newBox, newLabel] = again.current.filter((e) => !e.isDeleted) as (ExcalidrawElement & { containerId?: string })[];
    expect(newLabel!.containerId).toBe(newBox!.id);
    expect(newBox!.boundElements).toEqual([{ type: "text", id: newLabel!.id }]);
    expect(again.current.filter((e) => e.isDeleted).map((e) => e.id).sort()).toEqual(["box", "label"]);
  });
});

describe("rearranging", () => {
  it("takes shapes along with their page and clears undo", async () => {
    start(3, { p000: [shape("a")], p001: [shape("b")] });
    await look(0, 2);
    await store.rearrange(layout(["p001", "p000", "p002"].map(head)));
    expect(onCanvas("a").y).toBe(STEP);
    expect(onCanvas("b").y).toBe(0);
    expect(onCanvas("a").version).toBe(1);
    expect(canvas.clear).toHaveBeenCalledTimes(1);
    notify();
    expect([...sessions.values()].flatMap((session) => session.saved)).toEqual([]);
  });
  it("keeps undo when a page is added at the end", async () => {
    start(2, { p000: [shape("a")] });
    await look(0, 1);
    change("a", { x: 3 });
    await store.rearrange(layout(["p000", "p001", "new"].map(head)));
    expect(canvas.clear).not.toHaveBeenCalled();
    expect(store.loaded()).toContain("new"); // it's near the view
  });
  it("keeps the same page in view", async () => {
    start(3);
    await look(1);
    canvas.setState({ scrollY: -STEP });
    await store.rearrange(layout(["new", "p000", "p001", "p002"].map(head)), "p001");
    expect(canvas.state.scrollY).toBe(-2 * STEP);
  });
  it("saves what was drawn on a page that goes away", async () => {
    start(3, { p001: [shape("b")] });
    await look(1);
    canvas.set(canvas.elements.map((e) => ({ ...e, x: 5, version: 2, versionNonce: nonce++ })));
    store.changed(canvas.elements, canvas.state as never);
    await store.rearrange(layout(["p000", "p002"].map(head)));
    expect(live("p001")).toEqual(["b"]);
    expect(sessions.get("p001")!.current[0]).toMatchObject({ version: 2 });
    expect(closed).toEqual(["p001"]);
    expect(canvas.elements).toEqual([]);
    expect(canvas.clear).toHaveBeenCalled();
  });
});

it("keeps the pages when a file is dropped over them", async () => {
  start(2, { p000: [shape("a")] });
  await look(0, 1);
  // Excalidraw replaces everything with the file, including its background.
  canvas.set([shape("dropped", 5000, 5000, { index: "a0" })]);
  canvas.setState({ viewBackgroundColor: "#ffffff" });
  notify();
  expect(canvas.state.viewBackgroundColor).toBe("transparent");
  expect(live("p000")).toContain("a");
  expect(canvas.elements.filter((e) => !e.isDeleted)).toHaveLength(2);
});
