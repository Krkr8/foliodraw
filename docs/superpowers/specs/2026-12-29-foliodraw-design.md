# FolioDraw design

## Why

The maintainer writes notes by hand and marks up PDFs. Today that takes two apps: Obsidian (with the Excalidraw plugin for whiteboards) and Saber (for PDFs and pages). Saber feels poor with a pen and breaks often; Obsidian has only the whiteboard. FolioDraw puts whiteboards, notebook pages and PDFs in one app, with Excalidraw's feel, for Windows and Linux. It is a public, open source app.

## Goals

- **Whiteboard:** Excalidraw's endless canvas.
- **Notebooks:** pages with a grid, lines or dots. A left or right setting per notebook moves the margin line and sets the page-turn direction, so Arabic and other right-to-left writing works. It can be changed later.
- **PDFs:** write on the pages, add sticky notes, insert blank pages between PDF pages.
- **Files:** a normal folder on disk (a "vault") with folders and files in a sidebar, as in Obsidian, plus search and recent files.
- **Pen and touch:** pressure, palm rejection, side-button erasing, partial stroke erasing, an on-screen eraser to hold, one-finger scrolling while the pen tool is active.
- **Safety:** autosave, version history, full offline use.
- **Sync:** between one person's own devices, through their own Google Drive.
- **Export:** notebooks and marked-up PDFs as normal PDFs.
- **Import:** Obsidian Excalidraw drawings. Saber notes come in as PDFs.
- **Updates:** Windows, AppImage and tar.gz all update themselves.

## Non-goals

- Live collaboration, accounts on a FolioDraw server, or any FolioDraw server.
- Phones and tablets, macOS.
- Reading Saber's own file format.
- Editing the text inside a PDF.

## Anti-goals

These would make it a failure even if every feature exists:

- Losing or silently overwriting someone's work.
- Handwriting that lags or feels worse than Excalidraw's.
- Falling behind on Excalidraw versions because our changes are hard to carry over.

## Approaches

| Approach | Trade-off | Result |
|---|---|---|
| **A. Electron + the standard Excalidraw package** | Bigger download, more memory; the same browser engine everywhere | **Chosen** |
| B. Tauri + the standard Excalidraw package | Smaller and lighter; on Linux it uses WebKitGTK | Ruled out: no pen support |
| C. Electron + a modified Excalidraw | Full control; every Excalidraw update is a manual merge | Not needed |

The maintainer asked for B if it worked. It doesn't: WebKitGTK 2.54 (the installed version) and its current development code report every pen as a mouse and set pressure to 0 (`Source/WebKit/Shared/gtk/WebEventFactory.cpp`; [WebKit bug 204115](https://bugs.webkit.org/show_bug.cgi?id=204115), open since 2019).

Measured on the maintainer's laptop, Excalidraw with 1,000 strokes in a hidden window: Electron 393 MB, WebKitGTK 297 MB. Idle CPU: 3% and 2% of one core. On Windows, Tauri also runs on Chromium (WebView2), so B would save little there.

## Constraints

- Electron, TypeScript, React, `@excalidraw/excalidraw` 0.18.1, **never modified**. Extra behavior goes around it: pointer events caught before Excalidraw sees them, its public API, and layers behind its canvas.
- Windows 10 or later (x64) and Linux (x64). Linux packages: AppImage and tar.gz.
- Everything works without internet, including fonts.
- MIT license.
- Unsigned on Windows at first. SignPath (free for open source) may come later.

### Checked with a prototype

- A side-button press can be turned into Excalidraw's own eraser from outside, and the pen tool returns afterwards.
- A page behind a transparent canvas stays lined up while scrolling and zooming.
- Swapping one 500-stroke page in a three-page window takes about 30 ms.
- Drawing stays at 60 frames per second with 6,000 strokes on screen. Scrolling is smooth with 1,000 visible strokes, but takes 27 ms per frame at 3,000.
- An Arabic handwriting font can be attached to Excalidraw's font by name with a CSS `unicode-range`.

Not yet checked: partial erasing from outside, and both of the maintainer's pens in FolioDraw itself.

## Files on disk

```
My vault/
  Physics/
    Lecture 1.folio/
      document.json          what it is: whiteboard, notebook or pdf
      pages/<pageId>.json    one file per page
      lists/<id>.json        pages of an imported PDF that nobody has changed yet
      assets/<fileId>.<ext>  images and PDFs, never changed once written
  .foliodraw/
    history/<pageId>/        older versions
    trash/                   deleted documents
    sync/                    what sync last saw
```

- A page file is a valid Excalidraw file with an extra `folio` block (id, document id, position, deleted, size, background).
- Importing a PDF writes one list with the details of all its pages, which never changes. A page gets its own file when it first changes, and that file counts from then on. A thousand small files took 3 s to write on Windows, and would take minutes to upload.
- Position is inside the page file. Two pages with the same position are ordered by id.
- Deleted shapes stay in the file, marked as deleted. `serializeAsJSON` is used only for export, because it drops them.
- Each detail in a `folio` block or `document.json` that can change is stored with a counter and the device id, so it can be merged by itself: the higher counter wins, then the higher device id. Clocks are not used.
- Files are written to a temporary file and renamed, so a crash never leaves half a file.
- Names must work on both systems: characters and names Windows forbids are refused everywhere, and two names that differ only by upper or lower case can't share a folder.

## Notebooks and PDFs

One Excalidraw canvas shows the document as a continuous strip. Only pages near the view are loaded into it. Paper, margin line and PDF pages are drawn on a layer behind the transparent canvas. A shape belongs to the page its center is on. Undo must never bring a shape back onto the wrong page after its page was unloaded.

Sticky notes are Excalidraw shapes with a note color, so they appear in exports like any other shape.

## Sync

FolioDraw has no server and learns nothing about its users. It asks Google only for `drive.file` (files FolioDraw created), not for name, email or profile. The sign-in token stays on the device, encrypted by the operating system.

**Layout in Drive:** each device uploads only its own copy of a page (`<pageId>/<deviceId>.json`). No device ever overwrites another's file, so simultaneous uploads can't lose work. Images and PDFs are uploaded before the pages that use them.

**Merging:** FolioDraw remembers what it last synced, so it can tell when both sides changed.

1. Changed on one side: that change is used.
2. Changed on both sides, different properties (color and position, say): both are kept. Position, size, points and angle count as one property.
3. The same property changed on both sides: the higher Excalidraw version wins, then the lower `versionNonce`. The losing version goes into the page's history, marked as a conflict.
4. Deleted on one side, changed on the other: the shape stays. A box whose label was edited comes back with its label.
5. The same stroke partly erased on both sides: one side's pieces are kept, the other's go into history.
6. A page deleted on one side and edited on the other stays.

All devices must end up with the same page whatever order they sync in. This gets randomized tests with three devices.

**Deletion marks** stay, but lose their weight: 90 days after a shape was deleted, only its id, version and counters are left (under 200 bytes instead of often several thousand). So no device has to confirm anything, a wrong clock can't bring anything back, and a device can return after any time and its changes are merged as usual.

**Deleted documents** leave the storage after 90 days: each device removes what it uploaded for them and counts that in the document's details. If someone who was away had written in such a document, it comes back, and whoever still has its files (in the vault or in the vault's trash) uploads them again. Deleted pages stay, so they can be brought back at any time.

**Computers that aren't what they were.** Each vault on each computer has its own device id. At every look, a device checks that its own file in the storage is the one it uploaded. If it isn't, or the device has no notes of what it uploaded, the vault was put back from a backup or copied to another computer: it stops before writing anything and goes on with a new id. What was changed in it since its last sync is counted again under the new id, so a deletion elsewhere can't win against it unseen.

**Files that don't arrive.** A device that has looked for a file in vain for ten minutes lists it in its own copy of the document, and whoever has it uploads it again. After a day it no longer counts as waiting, since the computer it should come from most likely broke while uploading; it's still looked for every ten minutes.

**Storage is replaceable.** The sync code talks to a small interface (list, read, write, delete). Google Drive is one version. The other is **any folder**, for people who prefer Syncthing, Nextcloud or Dropbox. It needs no sign-in, and tests use it too.

## Updates

All three packages use one updater, following Taskwise's: fetch the newest published GitHub release, check the Ed25519 signature on `SHA256SUMS`, check the file against it, then install and restart. AppImage replaces its own file, tar.gz swaps the program folder and keeps the old one until the swap succeeds, and Windows runs the new installer silently. If a check fails, nothing is installed.

## Stages

Each stage gets its own plan, written when the one before it is done, and ends with a release.

| Stage | Contents | Release |
|---|---|---|
| 1. Foundation | App, packages, updates, vault, whiteboard, pen, history, Arabic font | 0.1 |
| 2. Notebooks | Pages, paper styles, left or right side, page strip, PDF export | 0.2 |
| 3. PDFs | Open, write, sticky notes, inserted pages, export | 0.3 |
| 4. Sync | Merge, any-folder sync, Google Drive, homepage and privacy policy | 0.4 |
| 5. Design | A look of its own for the whole app, see below | 0.5 |
| 6. Launch | Obsidian import, polish, install guides, Google verification | 1.0 |

Google sign-in can be built and tested without verification. The maintainer has to create the Google project, because it needs their account.

### The design stage

Agreed with the maintainer on 2026-12-31: the look comes after sync, when every screen exists. It changes nothing about how documents are saved, so waiting costs nothing.

- **What it covers:** colors in light and dark, type (Latin and Arabic side by side), spacing, icons, the app icon, the sidebar, page bar, dialogs, notices, the empty start screen, sync's screens, and the pages' desk and paper colors.
- **How it starts:** two or three directions as pictures of the real screens, in light and dark, for the maintainer to pick from. Nothing is built before that.
- **What stays:** Excalidraw's own controls keep their behavior and place. They follow through the CSS variables Excalidraw offers; the library itself isn't changed. Pen and touch targets don't get smaller. What people drew never changes its color.
- **Until then:** new screens use the variables in `app.css` and no colors or sizes of their own, so the design can change them in one place.
- **Known wish:** photos in PDFs look like negatives in the dark theme; a setting or an exception for photos belongs here.

## How the work is delivered

- One pull request per task. In the first build session, each is merged as soon as the local checks pass.
- GitHub's checks are not relied on. Every pull request is built and tested on both the Fedora laptop and the Windows PC before it is merged.
- GitHub builds release files as a draft. The actual files are downloaded, installed and tested on both machines before publishing.

## Left to the builder

Component structure, styling within Excalidraw's look until the design stage, exact wording, and test helpers.
