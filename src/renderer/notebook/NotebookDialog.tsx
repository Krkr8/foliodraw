import { useState } from "react";
import { paperLines } from "../../shared/paperLines";
import { A4 } from "../../shared/strip";
import type { DocumentFile, PageHead, PageSize, PaperStyle, Side } from "../../shared/types";
import { Dialog } from "../Dialog";

const STYLES: [PaperStyle, string][] = [
  ["grid", "Grid"],
  ["lines", "Lines"],
  ["dots", "Dots"],
  ["blank", "Blank"],
];
const LETTER: PageSize = { width: 816, height: 1056 };
const sideways = ({ width, height }: PageSize): PageSize => ({ width: height, height: width });
const SIZES: [string, PageSize][] = [
  ["A4", A4],
  ["A4, wide", sideways(A4)],
  ["Letter", LETTER],
  ["Letter, wide", sideways(LETTER)],
];
const SIDES: [Side, string, string][] = [
  ["left", "Left", "For writing from left to right. The → key turns to the next page."],
  ["right", "Right", "For Arabic and other writing from right to left. The ← key turns to the next page."],
];

interface Props {
  /** True for a document made from a PDF. */
  isPdf: boolean;
  settings: NonNullable<DocumentFile["notebook"]>;
  page: PageHead;
  number: number;
  onNotebook(changes: { side?: Side; paper?: PaperStyle; size?: PageSize }): void;
  onPage(changes: { paper: PaperStyle | null }): void;
  onClose(): void;
}

/** A small corner of a page. */
function Sample({ style }: { style: PaperStyle }) {
  const [width, height] = [120, 84];
  const { across, down } = paperLines({ width, height: height + 90 }, style, "left");
  const ys = across.map((y) => (style === "lines" ? y - 72 : y)).filter((y) => y < height);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} aria-hidden>
      {style === "dots" ? (
        ys.flatMap((y) => down.map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.6" />))
      ) : (
        <path d={[...ys.map((y) => `M0 ${y}h${width}`), ...down.map((x) => `M${x} 0v${height}`)].join("")} />
      )}
    </svg>
  );
}

/** Paper, margin and page size. Changes show right away, behind the dialog. */
export function NotebookDialog({ isPdf, settings, page, number, onNotebook, onPage, onClose }: Props) {
  const [first] = useState(settings.size.v);
  const sizes = SIZES.some(([, size]) => size.width === first.width && size.height === first.height) ? SIZES : [["As before", first] as [string, PageSize], ...SIZES];
  // Shown at once; saving takes a moment.
  const [chosen, setChosen] = useState({ paper: settings.paper.v, side: settings.side.v, size: settings.size.v, own: page.paper?.v ?? null });
  const choose = (changes: { side?: Side; paper?: PaperStyle; size?: PageSize }) => {
    setChosen({ ...chosen, ...changes });
    onNotebook(changes);
  };
  return (
    <Dialog label="Paper and margin" onClose={onClose} className="settings notebook-settings">
      <h2>Paper and margin</h2>
      <fieldset className="choices papers">
        <legend>{isPdf ? "Paper of pages you add" : "Paper"}</legend>
        {STYLES.map(([style, label]) => (
          <label key={style}>
            <Sample style={style} />
            <span>
              <input type="radio" name="paper" checked={chosen.paper === style} onChange={() => choose({ paper: style })} />
              {label}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="choices">
        <legend>Margin</legend>
        {SIDES.map(([side, label, detail]) => (
          <label className="setting" key={side}>
            <input type="radio" name="side" aria-label={label} checked={chosen.side === side} onChange={() => choose({ side })} />
            <span>
              {label}
              <small>{detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <section>
        {!page.pdf && (
          <label className="setting-row">
            <span>Paper of page {number}</span>
            <select
              value={chosen.own ?? ""}
              onChange={(event) => {
                const own = (event.target.value || null) as PaperStyle | null;
                setChosen({ ...chosen, own });
                onPage({ paper: own });
              }}
            >
              <option value="">{isPdf ? "Same as the others" : "Same as the notebook"}</option>
              {STYLES.map(([style, label]) => (
                <option key={style} value={style}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* In a PDF, new pages are as large as the one next to them. */}
        {!isPdf && (
          <label className="setting-row">
            <span>Size of new pages</span>
            <select
              value={sizes.findIndex(([, { width, height }]) => width === chosen.size.width && height === chosen.size.height)}
              onChange={(event) => choose({ size: sizes[Number(event.target.value)]![1] })}
            >
              {sizes.map(([label], i) => (
                <option key={label} value={i}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
