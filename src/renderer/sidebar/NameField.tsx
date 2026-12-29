import { useState } from "react";

/** Names a new or existing item in place. `onSave` rejects with a message to show. */
export function NameField({ initial, level, onSave, onCancel }: { initial: string; level: number; onSave(name: string): Promise<void>; onCancel(): void }) {
  const [name, setName] = useState(initial);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    if (name === initial && initial) return onCancel();
    setSaving(true);
    try {
      await onSave(name);
    } catch (error) {
      setProblem((error as Error).message);
      setSaving(false);
    }
  };

  return (
    <div className="name-field" style={{ paddingInlineStart: 12 + level * 16 }}>
      <input
        type="text"
        aria-label="Name"
        aria-invalid={!!problem}
        dir="auto"
        autoFocus
        onFocus={(event) => event.target.select()}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setProblem("");
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") void save();
          if (event.key === "Escape") onCancel();
        }}
        onBlur={() => (name.trim() ? void save() : onCancel())}
      />
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
