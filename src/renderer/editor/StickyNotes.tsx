import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { ChevronIcon, NoteIcon } from "../icons";
import { useStored } from "../stored";
import { NOTE_COLORS, type NoteColor } from "./notes";
import { addNote, type Area } from "./stickyNote";

const NAMES = Object.keys(NOTE_COLORS) as NoteColor[];

/** The button for sticky notes, and next to it the one for their color. */
export function StickyNotes({ api, area }: { api: ExcalidrawImperativeAPI; area(): Area | null }) {
  const [stored, setColor] = useStored<NoteColor>("note-color", "Yellow");
  const color = NAMES.includes(stored) ? stored : "Yellow";
  const [choosing, setChoosing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const add = (color: NoteColor) => addNote(ref.current!.closest<HTMLElement>(".board")!, api, color, area());

  useEffect(() => {
    if (!choosing) return;
    ref.current!.querySelector<HTMLButtonElement>("[aria-checked=true]")?.focus();
    const outside = (event: Event) => !ref.current?.contains(event.target as Node) && setChoosing(false);
    addEventListener("pointerdown", outside, true);
    return () => removeEventListener("pointerdown", outside, true);
  }, [choosing]);

  return (
    <div className="sticky-notes" ref={ref} onKeyDown={(event) => event.stopPropagation()}>
      <button aria-label="Add sticky note" title="Add sticky note" onClick={() => add(color)} style={{ "--note": NOTE_COLORS[color] } as React.CSSProperties}>
        <NoteIcon />
      </button>
      <button className="note-colors-button" aria-label="Color of sticky notes" title="Color of sticky notes" aria-haspopup="menu" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
        <ChevronIcon />
      </button>
      {choosing && (
        <div
          className="note-colors"
          role="menu"
          aria-label="Color"
          onKeyDown={(event) => {
            const buttons = [...event.currentTarget.querySelectorAll("button")];
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
            if (event.key === "Escape") setChoosing(false);
            else if (step) buttons.at((buttons.indexOf(document.activeElement as HTMLButtonElement) + step) % buttons.length)?.focus();
            else return;
            event.preventDefault();
          }}
        >
          {NAMES.map((name) => (
            <button
              key={name}
              role="menuitemradio"
              aria-checked={name === color}
              aria-label={name}
              title={name}
              style={{ background: NOTE_COLORS[name] }}
              onClick={() => {
                setChoosing(false);
                setColor(name);
                add(name);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
