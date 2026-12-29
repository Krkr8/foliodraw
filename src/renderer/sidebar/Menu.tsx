import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuEntry {
  label: string;
  danger?: boolean;
  action(): void;
}

/** A right-click menu. Works with the arrow keys too. With `above`, it ends at that place instead of beginning there. */
export function Menu({ at, above, entries, onClose }: { at: { x: number; y: number }; above?: boolean; entries: MenuEntry[]; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(at);

  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    setPlace({ x: Math.max(4, Math.min(at.x, innerWidth - width - 4)), y: Math.max(4, Math.min(above ? at.y - height : at.y, innerHeight - height - 4)) });
    ref.current!.querySelector("button")?.focus();
  }, [at]);

  useEffect(() => {
    const outside = (event: Event) => !ref.current?.contains(event.target as Node) && onClose();
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", onClose);
    return () => {
      removeEventListener("pointerdown", outside, true);
      removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={{ left: place.x, top: place.y }}
      onKeyDown={(event) => {
        event.stopPropagation();
        const buttons = [...ref.current!.querySelectorAll("button")];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === "Escape" || event.key === "Tab") onClose();
        else if (event.key === "ArrowDown") buttons[(index + 1) % buttons.length]?.focus();
        else if (event.key === "ArrowUp") buttons.at(index - 1)?.focus();
        else return;
        event.preventDefault();
      }}
    >
      {entries.map((entry) => (
        <button
          key={entry.label}
          role="menuitem"
          className={entry.danger ? "menu-danger" : ""}
          onClick={() => {
            onClose();
            entry.action();
          }}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}
