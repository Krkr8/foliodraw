# Changelog

## 0.4.0

The same documents on all your computers.

- **Sync** through your own Google Drive, or through a folder that Syncthing, Nextcloud or Dropbox keeps the same. It's off until you turn it on under **Settings > Sync**. Google only lets FolioDraw see the files it made itself, and FolioDraw doesn't ask for your name or email address. [How it works](https://github.com/Krkr8/foliodraw/blob/main/docs/sync.md).
- **Write on both, even offline.** If two computers changed the same page, everything drawn on either stays. If they changed the same thing, such as the color of one shape, one wins and the page's history has the other.
- **Deleted shapes take up almost no space** after 90 days.

Each computer that syncs needs FolioDraw 0.4 or later.

## 0.3.2

- **Less memory with scanned PDFs.** A few seconds after you stop, FolioDraw gives back the pictures it no longer needs. With large scans on Windows, it then needs about 400 MB instead of 830.
- **Fixed:** Arabic, Persian and Hebrew text in exported PDFs can be searched and copied. In the handwriting font, Edge, Chrome and Brave found only half of our test words before, and now they find nine of ten. Words with vowel marks, brackets, and signs like ﷺ still depend on the PDF reader.
- **Fixed:** the first text you pasted could get a box that was too narrow, and exports cut it off.

## 0.3.1

Smoother and lighter. Sync through your own Google Drive comes next.

- **Smooth scrolling through full pages.** Racing through a notebook with hundreds of strokes on every page no longer stutters. While you scroll, full pages show a picture of your writing (other things look simpler for that moment), and the strokes themselves are there when you stop or touch the page with the pen.
- **Less memory.** Notebooks with full pages need about half as much on Windows, PDFs with large scans about a third less, and long books 10 to 25% less. In return, a jump to a far page of a PDF takes a moment longer when you haven't turned pages for a few seconds: up to half a second with large scans.
- **What you write on a sticky note belongs to it.** It moves along with the note, and it's copied, duplicated and deleted with it.
- **Fixed:** pen strokes ended a little too early after a drawing was opened again, and in exports.
- **Fixed:** a PDF export you cancelled at the last moment stayed in the temporary folder until you closed FolioDraw.

## 0.3.0

Write on PDFs. Sync through your own Google Drive comes next.

- **Import PDFs** with the new button in the sidebar, or drop them on the window. Write on them with everything you have in a notebook. Scans and books with hundreds of pages open right away and stay smooth. The original file is never changed.
- **Pages in between.** Add your own pages between those of a PDF, move and delete them, or put a whole PDF into a notebook with **Insert PDF…** in the page menu.
- **Sticky notes** in five colors, on every page and whiteboard.
- **Export the PDF with your writing on it.** Text can still be searched, and links and chapters go on working. So do forms, except for the fields you wrote on. Pages you deleted are gone from the exported file.
- PDFs in Arabic, Chinese or Japanese show correctly without internet, also when their fonts aren't in the file.

PDFs that ask for a password can't be imported. Save a copy without one in another app first.

If several computers use the same folder, update FolioDraw on all of them: 0.2 doesn't show PDF pages.

## 0.2.1

- **Fixed:** the first time FolioDraw started, its browser engine downloaded a spelling dictionary from a Google server (on Linux, and possibly on Windows PCs without English spell checking), although FolioDraw doesn't check spelling. Nothing you wrote was sent. Now FolioDraw contacts only GitHub, to look for updates, and you can turn that off.
- If the check for updates fails, for example because the computer isn't online yet, FolioDraw tries again after 15 minutes instead of the next day.

## 0.2.0

Notebooks are here. PDFs to write on come next.

- **Notebooks** with grid, lined, dotted or blank pages, in millimeters that are right when you print them. Add, move and delete pages, and bring deleted ones back at any time. Notebooks with hundreds of pages open right away.
- **The margin on the left or right.** With the margin on the right, pages turn from right to left, as in an Arabic notebook. Changing the side or the paper never moves what you wrote.
- **Export to PDF** for notebooks and whiteboards, with or without the paper. Text in it can be searched and copied.
- Each page has its own version history.
- **Fixed:** in SVG exports, right-aligned Arabic text was in the wrong place and frames didn't cut off what's outside them.
- **Fixed:** if another program changed a whiteboard's file while it was open, a shape could disappear in rare cases.

If several computers use the same folder, update FolioDraw on all of them: 0.1 shows only the first page of a notebook. Whiteboards stay as they are.

## 0.1.1

- If a drawing can't be saved while an update is about to restart FolioDraw, and you choose **Keep open**, the update is offered again. Before, the message stayed on "Restarting…", and the update was installed the next time you closed FolioDraw.

## 0.1.0

The first version. Whiteboards work; notebook pages, PDFs and Google Drive come next.

- Endless whiteboards with everything Excalidraw can do, in folders on your own computer.
- Saved as you draw, with a version history for each whiteboard. Works without internet.
- Pen and touch: pressure, an eraser on the pen's side button, an eraser that takes out only what it touches, scrolling with one finger, and no marks from a resting hand.
- Arabic text in a handwriting font.
- Export as PNG, SVG or an Excalidraw file.
- For Windows and Linux (AppImage and tar.gz). Every package can update itself.
