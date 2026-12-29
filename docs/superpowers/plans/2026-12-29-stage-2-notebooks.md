# Stage 2: Notebooks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release FolioDraw 0.2: notebooks with grid, lined or dotted pages, a margin on the left or right that can change at any time, and export to PDF.

**Architecture:** One Excalidraw canvas shows a notebook as a vertical strip of pages. Pages near the view are loaded into it, each shifted to its place in the strip; saving shifts them back and writes one file per page. Paper is drawn on a layer behind the transparent canvas. Pure functions decide where pages are and which page a shape belongs to.

**Tech Stack:** As in Stage 1, plus `fractional-indexing` 4.0.0 (page positions). PDF export uses Electron's own `printToPDF`.

**Spec:** `docs/superpowers/specs/2026-12-29-foliodraw-design.md`

## What Stage 1 taught us

- **Speed:** with 500 strokes a page, 5 and 20 loaded pages both draw and scroll at 60 frames per second (308 and 436 MB). 60 loaded pages froze the app. So: load more than the view needs, but never more than 8,000 shapes.
- **Undo reaches unloaded pages:** after a page was taken off the canvas, undo and redo put its shapes back. Excalidraw's undo can only be cleared as a whole (`api.history.clear()`).
- **Undo stores positions on the canvas:** once a page moves in the strip, older undo steps would put shapes on the wrong page.
- `updateScene` with `CaptureUpdateAction.IMMEDIATELY` leaves out shapes that came onto the canvas with `EVENTUALLY`. Go back to the state before, then apply everything at once (see `partialEraser.ts`).
- **Saving belongs to the document, not to the editor** (`editor/sessions.ts`). A session lives until its last change is on disk, also after another document was opened. Anything that saves goes through it.
- **A page is only written over the content it was made from:** `readPage` returns a `rev`, `writePage` takes it back, and returns a `conflict` if another program changed the file. A new way to write a page needs the same.
- **A known gap:** an outside change within about 0.7 ms of a save is still overwritten (3 to 5 of 150 timed collisions on Windows). Closing it by moving the old file aside would leave no file for a moment. Stage 4's sync must not depend on this path: it keeps each device's copy in a file of its own.
- `tests/e2e/chaos.spec.ts` draws, switches, renames and edits from outside at random and counts every shape. The review before 0.1 found six ways to lose work that the planned tests had missed; extend this test with every new way to change a document.
- Windows reports a folder as changed whenever a file in it is saved.
- Fingers never reach Excalidraw while someone writes with a pen (`penInput.ts`). Anything new that listens for touches has to go through that module.

## Global Constraints

- Everything under "Global Constraints" in `2026-12-29-stage-1-foundation.md` still applies.
- Coordinates in a page file start at the page's top left corner. Only the strip knows where a page is on the canvas.
- 96 units are one inch: A4 is 794 × 1123, Letter 816 × 1056. The gap between pages is 24.
- Paper: grid and dots every 5 mm, lines every 8 mm, margin line 25 mm from the chosen side.
- A shape belongs to the page its center is on. A text inside a box follows the box; everything in a frame follows the frame. A shape between or beside pages belongs to the nearest one.
- A shape that moves to another page is marked as deleted on the old page and appears on the new one with the same id.
- Whiteboards made with 0.1 open unchanged.

## Delivery

One pull request per task, tested on the laptop and the PC with `npm run check`, `npm run dist` and `npm run dist:test`. In Stage 1 each was merged right away; that was for the first session only. Ask the maintainer how they want it this time.

## Review Focus

1. **Undo after adding, moving or deleting a page, or after scrolling far away:** no shape ever ends up on the wrong page or comes back twice. (Tasks 3, 5)
2. **A stroke across the gap between two pages, or a selection dragged to another page:** nothing is lost or doubled after reopening. (Tasks 2, 3)
3. **A 300-page notebook:** opens in under a second and stays smooth. (Tasks 1, 7)
4. **Changing the margin side of a written notebook:** the handwriting stays exactly where it was; only the paper changes. (Task 4)
5. **A damaged page in the middle of a notebook:** the others open, and that page comes back from its history. (Tasks 1, 3)

## Files

| Path | Responsibility |
|---|---|
| `src/shared/types.ts` | `NotebookDetails`, `PageHead`, `Paper`, new page details |
| `src/shared/strip.ts` | Where pages are; which page a shape is on; shifting shapes |
| `src/main/vault/pageHead.ts`, `vault.ts` | Reading page details without the strokes; adding and changing pages |
| `src/renderer/notebook/Notebook.tsx` | The strip editor |
| `src/renderer/notebook/pageStore.ts` | Which pages are loaded, saved and undoable |
| `src/renderer/notebook/Paper.tsx`, `drawPaper.ts` | The layer behind the canvas |
| `src/renderer/notebook/PageBar.tsx`, `NotebookDialog.tsx` | Page number, turning, page menu; paper and side |
| `src/renderer/editor/useBoard.tsx` | What whiteboards and notebooks share, taken out of `Whiteboard.tsx` |
| `src/main/pdf.ts`, `src/renderer/notebook/printPages.ts` | Export to PDF |

---

### Task 1: Notebook files

**Files:** Create `src/main/vault/pageHead.ts`, `tests/unit/vault/{pageHead,notebook}.test.ts`; modify `src/shared/{types,bridge}.ts`, `src/main/vault/vault.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, `src/renderer/editor/sessions.ts`

**Interfaces:**
- Produces:

```ts
type Side = "left" | "right";
type PaperStyle = "blank" | "grid" | "lines" | "dots";
interface PageSize { width: number; height: number }
interface DocumentFile { format: 1; id: string; kind: "whiteboard" | "notebook"; createdAt: number; notebook?: { side: Stamped<Side>; paper: Stamped<PaperStyle>; size: Stamped<PageSize> } }
// In PageFile.folio, for notebook pages only:
//   size: Stamped<PageSize>; paper: Stamped<PaperStyle | null>   (null: as the notebook)
type PageHead = PageFile["folio"];
interface OpenDocument { path: string; document: DocumentFile; pages: PageHead[]; skipped: string[] }
readHead(file: string): Promise<PageHead>
vault.createDocument(parent, name, kind?: "whiteboard" | "notebook"): Promise<string>
vault.readPage(docPath, pageId): Promise<{ page: PageFile; rev: string; recovered: boolean }>
vault.addPage(docPath, after: string | null, details?: { size?: PageSize; paper?: PaperStyle | null }): Promise<PageHead>
vault.changePage(docPath, pageId, changes: { position?: string; deleted?: boolean; size?: PageSize; paper?: PaperStyle | null }): Promise<{ head: PageHead; rev: string }>
vault.changeNotebook(docPath, changes: { side?: Side; paper?: PaperStyle; size?: PageSize }): Promise<DocumentFile>
```

- `open` no longer returns shapes; `readPage` does, and brings a damaged page back from its history (moved from `open`). `openSession` calls `open`, then `readPage`.

- [ ] **Step 1: Write failing tests:**
  - `readHead` returns the `folio` block of a page file with 5,000 strokes and reads at most 64 kB of it; it falls back to reading everything if another program wrote the keys in a different order; it throws for a damaged file.
  - A new notebook has one page, grid paper, side `left`, size A4, and appears in `tree()`.
  - `addPage(doc, first)` between two pages sorts between them, also a hundred times in a row at the same place.
  - `addPage` after one of two pages with **equal** positions still lands after it, on every device: the later one of the equal pages gets a new position first.
  - Each changed detail counts its own `n` up by one and has this device's id; unchanged details keep theirs.
  - `changePage(..., { deleted: true })` hides the page from `open` and keeps its file.
  - A damaged page doesn't stop `open`; `readPage` recovers it and says so.
- [ ] **Step 2: Run `npx vitest run tests/unit/vault`.** Expected: FAIL.
- [ ] **Step 3: Implement.** `JSON.stringify` writes `folio` before `elements`, so `readHead` reads the first 64 kB and parses up to `,"elements":[`. Writes of one page are queued, so `changePage` and `writePage` never overwrite each other's part. `changePage` returns the new `rev`, or an open page's next save would look like a conflict.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS, including every Stage 1 test. **Commit** `feat: notebook files`.

### Task 2: Pages in a strip

**Files:** Create `src/shared/strip.ts`, `tests/unit/strip.test.ts`

**Interfaces:**
- Consumes: `PageHead`.
- Produces:

```ts
interface Slot { id: string; x: number; y: number; width: number; height: number }
const PAGE_GAP = 24;
layout(pages: readonly PageHead[]): Slot[]                    // x = -width / 2, y going down
slotAt(slots: readonly Slot[], y: number): Slot               // the nearest page
shift<T extends ExcalidrawElement>(elements: readonly T[], slot: Slot, to: "strip" | "page"): T[]
pagesOf(elements: readonly ExcalidrawElement[], slots: readonly Slot[]): Map<string, string>   // element id -> page id
```

- [ ] **Step 1: Write failing tests:** shifting to the strip and back gives exactly the same numbers for x and y with one decimal, for 1,000 random shapes; versions don't change; a stroke with its center in the gap belongs to the nearer page; a label follows its box, a framed shape its frame; a rotated shape uses its center; a shape far left of page 2 belongs to page 2; pages of different sizes are centered on each other.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** Round to 1/1024 after shifting back, so repeated saving doesn't make numbers drift. `pagesOf` remembers its answer per shape and version.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: notebook strip layout`.

### Task 3: The notebook editor

**Files:** Create `src/renderer/notebook/{Notebook.tsx,pageStore.ts}`, `src/renderer/editor/useBoard.tsx`, `tests/unit/pageStore.test.ts`, `tests/e2e/notebook.spec.ts`; modify `sessions.ts`, `Whiteboard.tsx`, `App.tsx`, `tests/e2e/chaos.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2, `Session` (one per loaded page, sharing the document's path), `keepDeleted`, `reconcileElements`.
- Produces: `createPageStore({ api, slots, load, save })` with `show(view: { top: number; bottom: number }): Promise<void>`, `changed(elements): void`, `rearrange(slots: Slot[]): Promise<void>`, `flush(): Promise<void>`, `loaded(): string[]`.

- [ ] **Step 1: Write failing unit tests** for the store with a fake canvas:
  - `show` loads the pages in view and two on each side, unloads nothing below 8,000 shapes, and unloads the farthest unedited pages first above it.
  - A page edited since undo was last cleared isn't unloaded, unless there is no other way below 8,000. Then undo is cleared first.
  - `changed` saves only the pages whose shapes changed.
  - Moving a shape from page 1 to page 2 saves both: deleted on 1, present on 2, same id. Moving it back leaves exactly one that isn't deleted.
  - `rearrange` saves first, moves loaded shapes to their new places, and clears undo if any loaded page moved. Adding a page at the end moves nothing and keeps undo.
- [ ] **Step 2: Write failing end-to-end tests:** draw on pages 1 and 2, reopen, both strokes are where they were; undo after scrolling 10 pages away removes the last stroke on its own page; a page changed on disk by something else is merged, as on a whiteboard; a 50-page notebook opens at the page last seen on this device. `chaos.spec.ts` also uses a notebook, and drags shapes from page to page.
- [ ] **Step 3: Run both.** Expected: FAIL.
- [ ] **Step 4: Implement.** Loading and unloading use `CaptureUpdateAction.NEVER`. `useBoard` holds what both editors need: Excalidraw's settings and menu, pen input, images, library, export, the save message.
- [ ] **Step 5: Run `npm run check`.** Expected: PASS. **Commit** `feat: notebook editor`.

### Task 4: Paper

**Files:** Create `src/renderer/notebook/{Paper.tsx,drawPaper.ts,notebook.css}`, `tests/e2e/paper.spec.ts`

**Interfaces:**
- Consumes: `Slot`, `PaperStyle`, `Side`.
- Produces: `drawPaper(context: CanvasRenderingContext2D, slots: Slot[], view: { scrollX: number; scrollY: number; zoom: number }, look: { paperOf(id: string): PaperStyle; side: Side; dark: boolean }): void`. Task 6 uses it for export.

- [ ] **Step 1: Write failing tests** that read pixels: at 100%, 250% and 40% zoom, a stroke drawn exactly on a grid line covers it after scrolling by a fraction of a pixel; the margin line is 25 mm from the left, and from the right after switching sides, while every shape keeps its position; lines have an even thickness; in the dark theme the paper is dark and its lines are visible.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** Excalidraw's background is `transparent`; Excalidraw darkens its canvas with a CSS filter, so the paper layer uses the same `--theme-filter`. Below 50% zoom, draw only every second line, below 25% none.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: notebook paper`.

### Task 5: Working with pages

**Files:** Create `src/renderer/notebook/{PageBar.tsx,NotebookDialog.tsx}`, `tests/e2e/pages.spec.ts`; modify `Sidebar.tsx`, `Tree.tsx`, `icons.tsx`

**Interfaces:**
- Consumes: `vault.addPage`, `changePage`, `changeNotebook`, `pageStore.rearrange`.
- Produces: `PageBar({ page, count, side, onTurn, onAdd, ... })`.

- [ ] **Step 1: Write failing end-to-end tests:**
  - The sidebar's menu has **New notebook**; notebooks and whiteboards have different icons.
  - The page bar shows "2 / 5". **Next page** scrolls to the next one, and on the last page adds one.
  - With the margin on the left, `→` turns to the next page when nothing is selected. With the margin on the right, `←` does, and the two buttons swap places. `Page Down` always goes on.
  - The page menu inserts before or after, moves up or down, changes this page's paper, and deletes. Deleting shows **Undo** for 10 seconds, which brings the page back at its place.
  - Changing the notebook's side or paper in its dialog shows right away and is there after reopening.
  - Every control is at least 40 px, works by keyboard, and has a name.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** Follow the look of the existing sidebar and dialogs.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: add, move, delete and turn pages`.

### Task 6: Export to PDF

**Files:** Create `src/main/pdf.ts`, `src/renderer/notebook/printPages.ts`, `tests/e2e/pdf.spec.ts`; modify `ExportDialog.tsx`, `src/shared/bridge.ts`

**Interfaces:**
- Consumes: `exportToSvg`, `arabicFontRules`, `drawPaper`'s measurements, `saveAs`.
- Produces: `window.folio.printPdf(pages: { svg: string; size: PageSize }[]): Promise<Uint8Array>`.

- [ ] **Step 1: Write failing tests:** a three-page notebook gives a PDF with three pages of 595 × 842 points; it has the paper if **Paper** is ticked and only the writing if not; a page with Arabic and Latin text contains selectable text; mixed page sizes are kept; a whiteboard's export also offers PDF, as one page the size of its content; shapes outside a page are cut off at its edge.
- [ ] **Step 2: Run it.** Expected: FAIL. **Step 3: Implement.** The main process opens a hidden window without scripts, network or preload, fills it with one SVG per page and calls `printToPDF` with `preferCSSPageSize`. Pages are made one at a time, so a long notebook doesn't fill the memory. The window is destroyed even if printing fails.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: export to PDF`.

### Task 7: Long notebooks

**Files:** Create `tests/e2e/longNotebook.spec.ts`

- [ ] **Step 1: Write the test:** a generated notebook with 300 pages of 500 strokes. Expected on the laptop: it opens in under 1 second, scrolling through 40 pages has a median frame of at most 20 ms, drawing on page 150 too, and the app stays under 700 MB.
- [ ] **Step 2: Run it, fix what misses the numbers, and record the results in the pull request. Commit** `perf: long notebooks`.

### Task 8: Release 0.2

- [ ] **Step 1:** Update `README.md`, `CHANGELOG.md` and the version.
- [ ] **Step 2:** Push the tag, then download, install and test the draft's files on the laptop and the PC. Update an installed 0.1 of each package to them. Publish only if all pass.
- [ ] **Step 3:** Write the Stage 3 plan (PDFs) using what Stage 2 taught us.
