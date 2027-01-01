<img src="assets/icon.svg" width="64" height="64" alt="">

# FolioDraw

Whiteboards, notebook pages and PDFs in one app, built on [Excalidraw](https://github.com/excalidraw/excalidraw). For Windows and Linux.

![A whiteboard about photosynthesis next to a sidebar with folders](docs/screenshot.png)

![A notebook page about waves on grid paper, with the margin on the left](docs/notebook.png)

![A lecture as a PDF, with a marked sentence, a circled part of a figure and a sticky note](docs/pdf.png)

**[Download](https://github.com/Krkr8/foliodraw/releases/latest)** and [install it](docs/install.md).

## What works today

- Endless whiteboards with everything Excalidraw can do, in folders on your own computer. No account, no internet needed.
- Notebooks with grid, lined, dotted or blank pages. The margin is on the left or, for Arabic and other languages written from right to left, on the right. You can change both at any time without moving what you wrote.
- PDFs to write on, with sticky notes, and with your own pages or other PDFs between their pages. Export them as a PDF again: its text, links and chapters stay.
- Saved as you draw, with a version history for each whiteboard and each page.
- Made for pens: pressure, an eraser on the pen's side button, an eraser that takes out only what it touches, scrolling with a finger, and no marks from a resting hand.
- Arabic text in a handwriting font.
- [The same documents on all your computers](docs/sync.md), if you want: through your own Google Drive, or a folder that Syncthing, Nextcloud or Dropbox keeps the same. You can write offline, and on two computers at once.
- Export as PDF, PNG, SVG or an Excalidraw file.
- [Updates itself](docs/updates.md) on Windows and Linux, as AppImage and as tar.gz.

Next comes a look of its own for the whole app. The [design](docs/superpowers/specs/2026-12-29-foliodraw-design.md) has the details.

## Building it

You need Node.js 22 or later.

```bash
npm install
npm run dev     # start the app while working on it
npm run check   # types, unit tests, build and end-to-end tests
```

On Linux, the end-to-end tests run on a hidden display if `mutter` is installed. `HEADED=1 npm run e2e` shows the windows.

## License

[MIT](LICENSE). The app also includes work by others; `THIRD-PARTY-NOTICES.txt` in every package lists it.
