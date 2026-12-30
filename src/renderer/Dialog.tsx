import { useEffect, useRef, type ReactNode } from "react";
import "./dialog.css";

/** A window over the app. Escape and clicking outside close it. */
export function Dialog({ label, onClose, children, className = "" }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    // A button that gets disabled loses the focus, and keys would go to the drawing behind.
    const keep = (event: KeyboardEvent) => ref.current && !ref.current.contains(document.activeElement) && event.stopImmediatePropagation();
    addEventListener("keydown", keep, true);
    return () => removeEventListener("keydown", keep, true);
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      aria-label={label}
      onClose={onClose}
      // Keys pressed here must not reach the drawing behind.
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.target === ref.current && onClose()}
    >
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
