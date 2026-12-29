import { useState } from "react";
import { Dialog } from "../Dialog";
import { search } from "./search";

export interface PickerItem {
  name: string;
  path: string;
  /** Where it is, shown after the name. */
  place?: string;
}

/** A search field over a list, used to open documents and to choose folders. */
export function Picker({ label, items, limit, onPick, onClose }: { label: string; items: PickerItem[]; limit: number; onPick(path: string): void; onClose(): void }) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const found = search(items, text).slice(0, text.trim() ? 50 : limit);
  const pick = (item?: PickerItem) => {
    if (!item) return;
    onClose();
    onPick(item.path);
  };
  return (
    <Dialog label={label} onClose={onClose} className="picker">
      <input
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded
        aria-controls="picker-list"
        aria-activedescendant={found[active] ? `picker-${active}` : undefined}
        placeholder={label}
        dir="auto"
        autoFocus
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") setActive(Math.min(active + 1, found.length - 1));
          else if (event.key === "ArrowUp") setActive(Math.max(active - 1, 0));
          else if (event.key === "Enter" && !event.nativeEvent.isComposing) pick(found[active]);
          else return;
          event.preventDefault();
        }}
      />
      <ul id="picker-list" role="listbox" aria-label="Results">
        {found.map((item, index) => (
          <li
            key={item.path}
            id={`picker-${index}`}
            role="option"
            aria-label={item.name}
            aria-selected={index === active}
            ref={(row) => void (index === active && row?.scrollIntoView({ block: "nearest" }))}
            onPointerMove={() => setActive(index)}
            onClick={() => pick(item)}
          >
            <bdi>{item.name}</bdi>
            {item.place && <bdi className="picker-place">{item.place}</bdi>}
          </li>
        ))}
      </ul>
      {found.length === 0 && <p className="picker-none">{text.trim() ? "Nothing has that in its name." : "There's nothing here yet."}</p>}
    </Dialog>
  );
}
