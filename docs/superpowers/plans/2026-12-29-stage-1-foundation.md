# Stage 1: Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release FolioDraw 0.1: a self-updating Windows and Linux whiteboard app with a vault of files, version history and good pen support.

**Architecture:** Electron's main process owns files, settings and updates. The renderer shows a file sidebar and the unmodified Excalidraw package, and reaches the main process only through a typed preload bridge. Pen features are modules that sit around Excalidraw and use its public API.

**Tech Stack:** Electron 45, electron-vite 6, electron-builder 26, TypeScript, React 19, `@excalidraw/excalidraw` 0.18.1, Vitest 5, Playwright 1.66.

**Spec:** `docs/superpowers/specs/2026-12-29-foliodraw-design.md`

## Global Constraints

- `@excalidraw/excalidraw` is exactly `0.18.1` and never modified or patched. All dependency versions are pinned.
- Targets: Windows 10+ x64 (NSIS installer), Linux x64 (AppImage and tar.gz).
- No network is needed except for update checks. Fonts ship with the app.
- Renderer: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Links open in the system browser.
- Deleted shapes stay in saved pages. `serializeAsJSON` is used only for export.
- Vault files are written to a temporary file, then renamed.
- App id `io.github.krkr8.foliodraw`, product name `FolioDraw`, repository `Krkr8/foliodraw`, MIT license.
- Private keys never enter the repository, logs or chat.
- Logs never contain file names or note contents.

## Delivery, for every task

1. Branch from `main` as `stage1/<n>-<name>`, commit, push, open a pull request.
2. On the laptop: `npm run check` and `npm run dist`, then start the built app.
3. On the PC (T3 environment `1bcaa456-3c86-4024-9f85-cc0199eb1951`): fetch the branch, run the same, start the built app.
4. Merge when both pass. Don't wait for GitHub's checks. If either fails, fix it first.

## Review Focus

1. **An Arabic, emoji or very long file name**, or one Windows forbids (`CON`, `a:b`, trailing dot): it works on both systems or is refused with a clear message. (Task 4)
2. **Closing the app or losing power right after a stroke:** the stroke is there on the next start, and no file is half-written. (Tasks 4, 6)
3. **A damaged page file:** the document opens from its last good version and the damaged file is kept. (Task 7)
4. **The pen leaves the window or is lifted while the side button is held:** the eraser doesn't get stuck. (Task 8)
5. **An update is cut off or the disk is full:** the current version still starts. (Task 3)

## Files

| Path | Responsibility |
|---|---|
| `src/shared/types.ts`, `src/shared/bridge.ts` | Data types; the typed bridge between processes |
| `src/main/index.ts`, `ipc.ts`, `settings.ts` | Window and lifecycle; request handlers; settings |
| `src/main/vault/names.ts`, `atomicWrite.ts`, `vault.ts`, `watcher.ts`, `history.ts` | Name rules; safe writes; documents and folders; outside changes; versions |
| `src/main/update/release.ts`, `verify.ts`, `installers.ts`, `key.ts` | Find, check and install updates |
| `src/preload/index.ts` | Exposes `window.folio` |
| `src/renderer/App.tsx`, `sidebar/`, `settings/`, `update/`, `history/` | Interface |
| `src/renderer/editor/Whiteboard.tsx`, `saver.ts`, `fonts.css`, `exporting.ts` | Excalidraw, autosave, Arabic font, export |
| `src/renderer/pen/penInput.ts`, `HoldEraser.tsx`, `splitStroke.ts`, `partialEraser.ts` | Pen features |
| `tests/unit/`, `tests/e2e/` | Vitest; Playwright driving the real app |
| `tool/` | Packaging, signing and check scripts |

---

### Task 1: App shell

**Files:** Create `package.json`, `electron.vite.config.ts`, `tsconfig.json`, `LICENSE`, `.gitignore`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/{index.html,main.tsx,App.tsx}`, `src/renderer/editor/Whiteboard.tsx`, `tests/e2e/{app.ts,shell.spec.ts}`; modify `README.md`

**Interfaces:**
- Produces: `launchApp(opts?: { userData?: string; vault?: string; env?: Record<string, string> }): Promise<{ app: ElectronApplication; page: Page; close(): Promise<void> }>` in `tests/e2e/app.ts`. It uses a fresh temporary folder for anything not given.
- Produces: scripts `dev`, `build`, `test` (Vitest), `e2e` (Playwright), `typecheck`, `check` (typecheck, test and e2e; typecheck and test run at the same time).
- Produces: in tests only (`FOLIODRAW_TEST=1`), `window.__excalidraw` is the Excalidraw API.

- [ ] **Step 1: Publish the repository.** Apply the maintainer's choice about visibility and commit email first. Then `gh repo create Krkr8/foliodraw --source . --push` with that visibility, and merge the design branch as the first pull request.
- [ ] **Step 2: Write the failing tests** in `shell.spec.ts`:

```ts
test("draws on Excalidraw without internet", async () => {
  const { page, close } = await launchApp();
  const outside: string[] = [];
  page.on("request", (r) => { if (/^https?:/.test(r.url())) outside.push(r.url()); });
  await page.keyboard.press("r");
  await page.mouse.move(500, 300); await page.mouse.down();
  await page.mouse.move(700, 420, { steps: 5 }); await page.mouse.up();
  expect(await page.evaluate(() => window.__excalidraw.getSceneElements().map((e) => e.type))).toEqual(["rectangle"]);
  expect(await page.evaluate(() => document.fonts.load("20px Excalifont").then((f) => f.length))).toBeGreaterThan(0);
  expect(outside).toEqual([]);
  await close();
});
test("the page can't reach Node", async () => {
  const { page, close } = await launchApp();
  expect(await page.evaluate(() => typeof (window as any).require)).toBe("undefined");
  await close();
});
```

- [ ] **Step 3: Run `npm run e2e`.** Expected: FAIL, no app to launch.
- [ ] **Step 4: Build the shell.** Copy Excalidraw's `dist/prod/fonts` into the renderer output at build time and set `window.EXCALIDRAW_ASSET_PATH` to it. Allow one running instance; a second start focuses the first. Remember window size and position. Add a content security policy that allows scripts only from the app.
- [ ] **Step 5: Run `npm run check`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: app shell with Excalidraw`.

### Task 2: Packages for Windows and Linux

**Files:** Create `electron-builder.yml`, `build/icon.png`, `build/icon.ico`, `tool/install.sh`, `tool/package-tar.mjs`, `tool/smoke.mjs`

**Interfaces:**
- Produces: `npm run dist`, writing for the current system `dist/FolioDraw-<version>-x64-setup.exe`, or `dist/FolioDraw-<version>-x86_64.AppImage` and `dist/foliodraw-<version>-linux-x64.tar.gz`.
- Produces: tar.gz layout `foliodraw-<version>-linux-x64/{install.sh,bundle/}`. `install.sh` copies `bundle` to `~/.local/share/foliodraw` and adds a menu entry and icon. The bundle contains `resources/install-kind` with the text `tar`.
- Produces: `node tool/smoke.mjs <executable>`: starts the app with temporary data, waits for Excalidraw, exits 0 on success.

- [ ] **Step 1: Write `tool/smoke.mjs`** and run it against a missing file. Expected: exit code 1 and `not found`.
- [ ] **Step 2: Configure packaging.** NSIS is per user, one click, with no administrator prompt. Icons come from `assets/icon.svg`.
- [ ] **Step 3: Build and smoke-test on both machines.** Test the AppImage, the program placed by `install.sh`, and the program placed by the Windows installer. Expected: exit code 0 for all three.
- [ ] **Step 4: Commit** `build: Windows installer, AppImage and tar.gz`.

### Task 3: Signed self-updates

Follow `~/Documents/projects/taskwise`: `docs/updates.md`, `app/lib/update/`, `tool/sign_release.sh`, `.github/workflows/release.yml`.

**Files:** Create `src/main/update/{release,verify,installers,key}.ts`, `src/renderer/update/UpdateBanner.tsx`, `tool/sign-release.mjs`, `.github/workflows/release.yml`, `docs/updates.md`, `tests/unit/update/*.test.ts`, `tests/e2e/update.spec.ts`

**Interfaces:**
- Produces: `findUpdate(current: string, kind: InstallKind): Promise<Update | null>`, where `type InstallKind = "windows" | "appimage" | "tar" | "manual"` and `interface Update { version: string; notes: string; fileUrl: string; fileName: string; sumsUrl: string; sigUrl: string }`. Drafts, pre-releases and versions that aren't newer give `null`.
- Produces: `verifySums(sums: Buffer, sig: Buffer, publicKeyBase64: string): Map<string, string>`, which throws `UpdateRejected` on a bad signature; `verifyFile(path: string, sha256: string): Promise<void>`, which throws `UpdateRejected`.
- Produces: `installTar(archive: string, installDir: string): Promise<void>` and `installAppImage(file: string, target: string): Promise<void>`.

- [ ] **Step 1: Write failing unit tests** with a key pair made inside the test:

```ts
it("accepts sums signed with the key", () => expect(verifySums(sums, sign(sums), pub).get("a.bin")).toBe(shaOfA));
it("rejects changed sums", () => expect(() => verifySums(changed, sign(sums), pub)).toThrow(UpdateRejected));
it("rejects a changed file", () => expect(verifyFile(changedFile, shaOfA)).rejects.toThrow(UpdateRejected));
it("offers 0.10.0 over 0.9.0", async () => expect((await findUpdate("0.9.0", "tar"))?.version).toBe("0.10.0"));
it("ignores the same version", async () => expect(await findUpdate("0.10.0", "tar")).toBeNull());
it("swaps the tar folder", async () => { await installTar(good, dir); expect(read(dir, "version")).toBe("new"); });
it("keeps the old version when the archive is cut off", async () => {
  await expect(installTar(truncated, dir)).rejects.toThrow();
  expect(read(dir, "version")).toBe("old");
});
it("keeps the old AppImage when the disk is full", async () => { /* rename fails: mock fs.rename with ENOSPC */
  await expect(installAppImage(file, target)).rejects.toThrow();
  expect(read(target)).toBe("old");
});
```

- [ ] **Step 2: Run `npm test`.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement the updater.** Check 15 seconds after start and then daily; settings can turn this off. Windows runs the verified installer with `--updated /S --force-run` and quits. Linux restarts through a detached shell that waits for the old process. Kind is `manual` when the program's place isn't writable; the banner then opens the download page. `FOLIODRAW_UPDATE_URL` replaces the GitHub address for tests; the signature check always applies.
- [ ] **Step 4: Create the release key** at `~/.config/foliodraw/update-signing-key.pem` with mode 600, put its public half in `key.ts`, and set the GitHub secret `UPDATE_SIGNING_KEY` from the file. Tell the maintainer to back it up.
- [ ] **Step 5: Add the release workflow.** A `v*` tag builds all three packages, signs `SHA256SUMS` and creates a **draft** release.
- [ ] **Step 6: Prove it with a local fake release.** Build 0.0.1 and 0.0.2, serve 0.0.2 locally, start 0.0.1 and press **Update and restart**. Expected: 0.0.2 runs, for AppImage and tar.gz on the laptop and the installer on the PC.
- [ ] **Step 7: Run `npm run check`.** Expected: PASS. **Commit** `feat: signed self-updates`.

### Task 4: Vault storage

**Files:** Create `src/shared/{types,bridge}.ts`, `src/main/vault/{names,atomicWrite,vault}.ts`, `src/main/{ipc,settings}.ts`, `tests/unit/vault/*.test.ts`

**Interfaces:**
- Produces, in `types.ts`:

```ts
export interface Stamped<T> { v: T; n: number; d: string }            // value, counter, device id
export interface DocumentFile { format: 1; id: string; kind: "whiteboard"; createdAt: number; path: Stamped<string>; deleted: Stamped<boolean> }
export interface PageFile {
  type: "excalidraw"; version: 2; source: "foliodraw";
  folio: { format: 1; id: string; docId: string; position: Stamped<string>; deleted: Stamped<boolean> };
  elements: readonly ExcalidrawElement[];                              // deleted ones included
  appState: { viewBackgroundColor: string }; files: Record<string, never>;
}
export type TreeNode = { type: "folder"; name: string; path: string; children: TreeNode[] } | { type: "document"; name: string; path: string; id: string; modified: number };
export interface OpenDocument { path: string; document: DocumentFile; pages: PageFile[] }
```

- Produces: `class Vault { constructor(root: string, deviceId: string); tree(): Promise<TreeNode[]>; createFolder(parent: string, name: string): Promise<string>; createDocument(parent: string, name: string): Promise<string>; open(path: string): Promise<OpenDocument>; writePage(docPath: string, page: PageFile): Promise<void>; addAsset(docPath: string, fileId: string, mime: string, bytes: Uint8Array): Promise<void>; readAsset(docPath: string, fileId: string): Promise<{ mime: string; bytes: Uint8Array }>; rename(path: string, name: string): Promise<string>; move(path: string, folder: string): Promise<string>; trash(path: string): Promise<void> }`. Paths are relative to the vault and use `/`. The returned strings are the new paths.
- Produces: `checkName(name: string): string`, which returns the NFC form or throws `BadName` with a message for the user.
- Produces: `writeAtomic(path: string, data: string | Uint8Array): Promise<void>`.
- Produces: `window.folio.vault` with the same methods, and `window.folio.settings.get()/set(partial)`.

- [ ] **Step 1: Write failing tests:**

```ts
it.each(["محاضرة ١", "Idea 💡", "x".repeat(120)])("accepts %s", (n) => expect(checkName(n)).toBe(n.normalize("NFC")));
it.each(["", ".", "a/b", "a\\b", "a:b", "CON", "nul.txt", "end.", "end ", "x".repeat(121)])("refuses %j", (n) => expect(() => checkName(n)).toThrow(BadName));
it("refuses names that differ only by case", async () => { await v.createDocument("", "Ideas"); await expect(v.createDocument("", "ideas")).rejects.toThrow(BadName); });
it("refuses paths outside the vault", async () => expect(v.open("../secret.folio")).rejects.toThrow());
it("keeps deleted shapes", async () => { await v.writePage(p, page([{ ...rect, isDeleted: true }])); expect((await v.open(p)).pages[0].elements[0].isDeleted).toBe(true); });
it("keeps the old file if writing fails", async () => { /* mock fs.rename to throw once */ await expect(v.writePage(p, changed)).rejects.toThrow(); expect((await v.open(p)).pages[0]).toEqual(original); });
it("never rewrites an asset", async () => { await v.addAsset(p, "id1", "image/png", a); await v.addAsset(p, "id1", "image/png", b); expect((await v.readAsset(p, "id1")).bytes).toEqual(a); });
it("moves deleted documents to the trash", async () => { await v.trash(p); expect(await v.tree()).toEqual([]); expect(await exists(root, ".foliodraw/trash")).toBe(true); });
```

- [ ] **Step 2: Run `npm test`.** Expected: FAIL, modules missing.
- [ ] **Step 3: Implement.** A new document has one page. `writeAtomic` writes next to the target, flushes to disk, then renames; on Windows it retries `EPERM` and `EBUSY` for up to 1 second. The tree hides names starting with a dot. The device id is random, made on first start and stored in settings, not in the vault.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: vault storage`.

### Task 5: File sidebar

**Files:** Create `src/renderer/sidebar/{Sidebar,Tree,QuickOpen}.tsx`, `src/renderer/Welcome.tsx`, `src/main/vault/watcher.ts`, `tests/e2e/sidebar.spec.ts`; modify `App.tsx`, `ipc.ts`

**Interfaces:**
- Consumes: `window.folio.vault`, `window.folio.settings` (Task 4).
- Produces: `watchVault(root: string, onChange: (paths: string[]) => void): () => void`, reporting only changes FolioDraw didn't make, grouped over 200 ms; `window.folio.vault.onChange(cb): () => void`.
- Produces: `App` state `openPath: string | null`, kept between starts.

- [ ] **Step 1: Write failing end-to-end tests:** the first start asks for a folder and suggests `Documents/FolioDraw`; creating a folder and a whiteboard inside it shows both; rename, drag into another folder and delete each change the disk; `Ctrl+P` with `phy` finds `Physics`; with an empty search it lists the 10 most recent documents; a document folder copied in from outside appears within 2 seconds; creating `a:b` shows the `BadName` message and keeps the typed text.
- [ ] **Step 2: Run `npm run e2e`.** Expected: FAIL.
- [ ] **Step 3: Implement** in Obsidian's arrangement: collapsible left sidebar, folders first, right-click menu, `F2` to rename, `Ctrl+N` for a new whiteboard. Touch targets are at least 40 px. It follows Excalidraw's light or dark theme.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: file sidebar`.

### Task 6: Whiteboards that save themselves

**Files:** Create `src/renderer/editor/saver.ts`, `tests/unit/saver.test.ts`, `tests/e2e/whiteboard.spec.ts`; modify `Whiteboard.tsx`, `src/main/index.ts`

**Interfaces:**
- Consumes: `open`, `writePage`, `addAsset`, `readAsset`, `onChange`.
- Produces: `createSaver(opts: { write(page: PageFile): Promise<void>; delayMs?: number; onState(s: "saved" | "saving" | "failed"): void }): { changed(page: PageFile): void; flush(): Promise<void> }`. The default delay is 1000 ms, writes never overlap, and a failed write is retried every 5 seconds with the newest page.

- [ ] **Step 1: Write failing unit tests** with fake timers: ten quick changes write once with the last page; a change during a write causes exactly one more write; `flush()` writes at once; after a failure the state is `failed`, and the newest page is written on the retry.
- [ ] **Step 2: Write failing end-to-end tests:** draw, close the window at once, reopen: the shape is there. Draw, wait 1.5 seconds, kill the process, reopen: the shape is there. Add an image, reopen: it shows. Switch documents during the delay: both are saved. Change the page file from outside while it is open: shapes from both sides are present.
- [ ] **Step 3: Run both.** Expected: FAIL.
- [ ] **Step 4: Implement.** Take shapes from `getSceneElementsIncludingDeleted()`. Quitting waits for `flush()`; after 5 seconds without success it asks whether to quit without saving. Outside changes are combined with `reconcileElements`, using shapes read *after* the file was loaded, and applied with `CaptureUpdateAction.NEVER`. Show a small "Couldn't save" notice only when the state is `failed`.
- [ ] **Step 5: Add a speed test** in `whiteboard.spec.ts`: with 1,000 visible strokes, the median frame while panning is at most 20 ms on the laptop. Skip it elsewhere.
- [ ] **Step 6: Run `npm run check`.** Expected: PASS. **Commit** `feat: whiteboards with autosave`.

### Task 7: Version history

**Files:** Create `src/main/vault/history.ts`, `src/renderer/history/HistoryDialog.tsx`, `tests/unit/vault/history.test.ts`, `tests/e2e/history.spec.ts`; modify `vault.ts`

**Interfaces:**
- Produces: `class History { constructor(dir: string, now?: () => number); record(page: PageFile): Promise<void>; list(pageId: string): Promise<{ id: string; time: number }[]>; read(pageId: string, id: string): Promise<PageFile>; prune(): Promise<void> }`.
- Produces: `restoreVersion(current: readonly ExcalidrawElement[], old: readonly ExcalidrawElement[]): ExcalidrawElement[]` in `src/shared/restoreVersion.ts`. Old shapes come back with a version above the current one; shapes that didn't exist then are marked deleted.

- [ ] **Step 1: Write failing tests:** the page is recorded when opened and every 10 minutes while it changes; an unchanged page isn't recorded twice; pruning keeps everything from the last 24 hours, then the last version of each day for 90 days; restored shapes have a higher version than the current ones; newer shapes become deleted; restoring first records the current page, so it can be undone from the list.
- [ ] **Step 2: Write the damaged-file test:** with `pages/<id>.json` cut in half, `open()` returns the newest recorded version, renames the bad file to `<id>.damaged-<time>.json`, and the app shows a notice.
- [ ] **Step 3: Run `npm run check`.** Expected: FAIL.
- [ ] **Step 4: Implement.** Versions are gzipped JSON. The dialog lists times with a preview made by Excalidraw's `exportToCanvas`, and a **Restore** button.
- [ ] **Step 5: Run `npm run check`.** Expected: PASS. **Commit** `feat: version history`.

### Task 8: Pen and touch

**Files:** Create `src/renderer/pen/{penInput.ts,HoldEraser.tsx}`, `src/renderer/settings/SettingsDialog.tsx`, `tests/e2e/{pointer.ts,pen.spec.ts}`; modify `Whiteboard.tsx`, `settings.ts`

**Interfaces:**
- Produces: `attachPenInput(host: HTMLElement, api: ExcalidrawImperativeAPI, options: () => PenOptions): () => void`, with `interface PenOptions { sideButtonErases: boolean; fingerScrolls: boolean; partialErase: boolean }`. All default to `true`.
- Produces: `sendPointer(page: Page, type: "down" | "move" | "up" | "cancel", at: { x: number; y: number; id?: number; kind?: "pen" | "touch"; button?: number; buttons?: number; pressure?: number }): Promise<void>` in `tests/e2e/pointer.ts`.

- [ ] **Step 1: Write failing end-to-end tests:** a press with `button: 2`, or with `button: 0, buttons: 3`, erases and the pen tool returns; no right-click menu opens; with the option off, it doesn't erase; after `cancel`, or the pointer leaving the window and the window losing focus, the tool is the pen; one finger scrolls by its movement and draws nothing while the pen tool is active; two fingers still zoom; with the selection tool one finger behaves as in plain Excalidraw; holding the on-screen eraser with one pointer while the pen moves erases, and releasing it returns the pen.
- [ ] **Step 2: Run `npm run e2e`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Listen on `host` in the capture phase. Turn a side-button press into a `pointerdown` with `button: 5, buttons: 32`, which Excalidraw already treats as its eraser. Finger scrolling applies in pen mode with the pen or eraser tool, while exactly one touch is down; Excalidraw still receives the touch so that zooming works. The hold button sits at the bottom, on the side chosen in settings.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS.
- [ ] **Step 5: Give the maintainer the build** to try with the Gaomon tablet and the laptop's pen. Record in the pull request what each button sends. Go on to Task 9 without waiting; fix what they report in its own pull request before Task 11.
- [ ] **Step 6: Commit** `feat: side-button eraser, finger scrolling and hold eraser`.

### Task 9: Partial stroke erasing

**Files:** Create `src/renderer/pen/{splitStroke,partialEraser}.ts`, `tests/unit/splitStroke.test.ts`; modify `penInput.ts`, `SettingsDialog.tsx`, `tests/e2e/pen.spec.ts`

**Interfaces:**
- Consumes: `PenOptions.partialErase`, `sendPointer`.
- Produces: `splitStroke(stroke: ExcalidrawFreeDrawElement, path: readonly [number, number][], radius: number): ExcalidrawFreeDrawElement[] | null`. `path` and `radius` are in scene units. `null` means untouched; `[]` means fully erased.
- Produces: `attachPartialEraser(host: HTMLElement, api: ExcalidrawImperativeAPI, enabled: () => boolean): () => void`.

- [ ] **Step 1: Write failing unit tests** on a stroke from (0,0) to (100,0), 101 points, pressure rising from 0 to 1:

```ts
it("cuts the middle", () => {
  const [a, b] = splitStroke(line, [[50, -5], [50, 5]], 5)!;
  expect(endX(a)).toBeCloseTo(45, 0); expect(startX(b)).toBeCloseTo(55, 0);
  expect(b.pressures[0]).toBeCloseTo(0.55, 1);
});
it("leaves a missed stroke alone", () => expect(splitStroke(line, [[50, 40], [50, 60]], 5)).toBeNull());
it("erases a covered dot", () => expect(splitStroke(dot, [[0, 0]], 5)).toEqual([]));
it("catches a fast swipe between points", () => expect(splitStroke(sparse, [[50, -50], [50, 50]], 2)).toHaveLength(2));
it("handles rotated strokes", () => expect(splitStroke({ ...line, angle: Math.PI / 2 }, [[40, 0], [60, 0]], 5)).toHaveLength(2));
it("keeps style and origin", () => { const [a] = splitStroke(line, [[50, 0]], 5)!; expect(a.strokeColor).toBe(line.strokeColor); expect(a.customData?.splitFrom).toBe(line.id); expect(a.id).not.toBe(line.id); });
```

- [ ] **Step 2: Write failing end-to-end tests:** erasing the middle of a stroke leaves two; one `Ctrl+Z` brings the whole stroke back; rectangles and text under the eraser stay; with the option off, the whole stroke goes; the side button and hold eraser use the same setting.
- [ ] **Step 3: Run both.** Expected: FAIL.
- [ ] **Step 4: Implement.** `splitStroke` measures the distance from each stroke segment to the eraser's path, adds a point where the edge crosses, turns any rotation into plain points (`angle: 0`), and recalculates `x`, `y`, `width` and `height`. A piece of a piece keeps the first `splitFrom`. The original is marked deleted. The eraser handles the pointer itself, so Excalidraw's eraser doesn't also run; changes made while moving use `CaptureUpdateAction.EVENTUALLY` and the last one `IMMEDIATELY`, giving one undo step. In partial mode only handwriting is erased. The eraser radius is 10 screen pixels, adjustable in settings from 4 to 40.
- [ ] **Step 5: Test the speed:** erasing across 1,000 visible strokes keeps the median frame at 20 ms or less on the laptop.
- [ ] **Step 6: Run `npm run check`.** Expected: PASS. **Commit** `feat: partial stroke eraser`.

### Task 10: Arabic handwriting font and export

**Files:** Create `src/renderer/editor/{fonts.css,exporting.ts}`, `tests/e2e/export.spec.ts`; modify `Whiteboard.tsx`

**Interfaces:**
- Produces: `exportWhiteboard(api: ExcalidrawImperativeAPI, format: "png" | "svg" | "excalidraw"): Promise<Blob>`.

- [ ] **Step 1: Write failing tests:** with the text `مرحبا`, `document.fonts.check("20px Excalifont", "مرحبا")` is true after loading and no request leaves the app; the exported PNG of that text differs from one made with the font removed; an exported SVG contains the Arabic font's data; an exported `.excalidraw` file has no deleted shapes and loads with `loadFromBlob`.
- [ ] **Step 2: Run `npm run e2e`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Ship Playpen Sans Arabic (`@fontsource/playpen-sans-arabic`, OFL-1.1, with its license file) as extra `@font-face` rules named `Excalifont` and `Virgil`, limited to `U+0600-06FF, U+0750-077F, U+FB50-FDFF, U+FE70-FEFF`. Load it before the first text is drawn. For SVG, add the font to the exported file's style.
- [ ] **Step 4: Run `npm run check`.** Expected: PASS. **Commit** `feat: Arabic handwriting font and export`.

### Task 11: Release 0.1

**Files:** Create `CHANGELOG.md`, `docs/install.md`; modify `README.md`, `package.json`

- [ ] **Step 1: Write the install guide** for all three packages, including Windows' "unknown publisher" message, and the changelog.
- [ ] **Step 2: Release 0.1.0.** Push the tag, download the draft's files with `gh release download`, then install and smoke-test each on its machine. Publish only if all pass.
- [ ] **Step 3: Release 0.1.1** with any fixes from pen testing, the same way.
- [ ] **Step 4: Prove real updates.** Start 0.1.0 of each package and press **Update and restart**. Expected: 0.1.1 runs and the vault is unchanged, three times out of three.
- [ ] **Step 5: Write the Stage 2 plan** (notebooks) using what Stage 1 taught us.
