import { useEffect, useState } from "react";
import type { Side } from "../../shared/types";
import { ChevronIcon, MoreIcon, PlusIcon } from "../icons";

/** Arabic and Persian keyboards have digits of their own. */
const digitsIn = (text: string) => text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15)).replace(/\D/g, "");

interface Props {
  /** Counts from 1. */
  number: number;
  count: number;
  side: Side;
  onTurn(by: 1 | -1): void;
  onGo(number: number): void;
  onMenu(at: { x: number; y: number }): void;
}

/** Turns pages. With the margin on the right, the next page is on the left, as in an Arabic book. */
export function PageBar({ number, count, side, onTurn, onGo, onMenu }: Props) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [number]);
  const isLast = number === count;
  const go = () => {
    const wanted = Number.parseInt(typed ?? "");
    setTyped(null);
    if (wanted >= 1) onGo(Math.min(wanted, count));
  };

  const [back, on] = side === "left" ? ["←", "→"] : ["→", "←"];
  const previous = (
    <button key="previous" className={`turn-${side === "left" ? "left" : "right"}`} aria-label="Previous page" title={`Previous page (${back})`} disabled={number <= 1} onClick={() => onTurn(-1)}>
      <ChevronIcon />
    </button>
  );
  const next = (
    <button
      key="next"
      className={isLast ? "" : `turn-${side === "left" ? "right" : "left"}`}
      aria-label={isLast ? "Add page" : "Next page"}
      title={`${isLast ? "Add page" : "Next page"} (${on})`}
      onClick={() => onTurn(1)}
    >
      {isLast ? <PlusIcon /> : <ChevronIcon />}
    </button>
  );
  const field = (
    <label key="number" className="page-number">
      <input
        type="text"
        inputMode="numeric"
        aria-label="Page"
        value={typed ?? number}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(digitsIn(event.target.value))}
        onKeyDown={(event) => {
          event.stopPropagation(); // digits choose tools in Excalidraw
          if (event.key === "Enter") go();
          else if (event.key === "Escape") setTyped(null);
          else return;
          event.currentTarget.blur();
        }}
        onBlur={() => setTyped(null)}
      />
      <span>/ {count}</span>
    </label>
  );
  return (
    <div className="page-bar" role="toolbar" aria-label="Pages" data-page={`${number} / ${count}`}>
      {side === "left" ? [previous, field, next] : [next, field, previous]}
      <button
        aria-label="Page menu"
        title="Page menu"
        aria-haspopup="menu"
        onClick={(event) => {
          const { left, top } = event.currentTarget.getBoundingClientRect();
          onMenu({ x: left, y: top - 8 });
        }}
      >
        <MoreIcon />
      </button>
    </div>
  );
}
