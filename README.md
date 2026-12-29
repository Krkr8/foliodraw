<img src="assets/icon.svg" width="64" height="64" alt="">

# FolioDraw

Whiteboards, notebook pages and PDFs in one app, built on [Excalidraw](https://github.com/excalidraw/excalidraw). For Windows and Linux.

FolioDraw is at an early stage. The [design](docs/superpowers/specs/2026-12-29-foliodraw-design.md) says what it will do.

## Building it

You need Node.js 22 or later.

```bash
npm install
npm run dev     # start the app while working on it
npm run check   # types, unit tests, build and end-to-end tests
```

On Linux, the end-to-end tests run on a hidden display if `mutter` is installed. `HEADED=1 npm run e2e` shows the windows.

## License

[MIT](LICENSE)
