// The threads panel as a drawer, for screens too narrow for the sidebar.
// Adapted from Plannotator's packages/ui/components/AnnotationPanel.tsx (the
// mobile panel: a dimmed backdrop that closes it, the panel fixed to the
// right edge, a close button in its header), cut down.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function ThreadsDrawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="fixed inset-0 z-[59] bg-[var(--bg)]/60 backdrop-blur-sm" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Threads"
        data-drawer
        className="fixed inset-y-0 right-0 z-[60] flex w-full max-w-sm flex-col border-l border-[var(--line)] bg-[var(--bg)] shadow-2xl"
      >
        <div className="flex items-center justify-end border-b border-[var(--line)] px-3 py-2">
          <button ref={closeRef} type="button" aria-label="Close threads" onClick={onClose} className="rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]">
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
      </aside>
    </>
  );
}
