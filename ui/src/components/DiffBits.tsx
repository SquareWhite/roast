// Small pieces of the diff view's file rows. Adapted from Plannotator
// (https://github.com/backnotprop/plannotator):
//   - `fileStatus`/`ChangeLetter`: packages/ui/utils/fileStatusLetter.ts and
//     `ChangeTypeLetter` in packages/ui/components/DiffFileTree.tsx (A, D and R
//     carry colour, a quiet M keeps the column even, a fixed slot keeps names aligned)
//   - `Counts`: `DiffCounts` in packages/ui/components/DiffFileTree.tsx and
//     packages/review-editor/components/HeaderTotals.tsx (+n −n, add-only rows leave no gap)
//   - `FilePath`: `TruncatedPath` in packages/review-editor/components/FileRowBits.tsx
//     (the directory takes the ellipsis, the file name stays visible)
//   - `BinaryNotice`: packages/review-editor/components/BinaryFileNotice.tsx (its wording)
// Cut down and restyled with roast's colours. Licence: MIT OR Apache-2.0.

import type { DiffFile } from "../../../src/shared/api.ts";

const LETTERS: Record<DiffFile["status"], { letter: string; title: string; className: string }> = {
  added: { letter: "A", title: "Added file", className: "font-semibold text-[var(--ok-ink)]" },
  deleted: { letter: "D", title: "Deleted file", className: "font-semibold text-[var(--warn)]" },
  renamed: { letter: "R", title: "Renamed file", className: "font-semibold text-[var(--agent)]" },
  modified: { letter: "M", title: "Modified file", className: "font-medium text-[var(--muted)]" },
};

/** The status letter, its tooltip and its colour. A rename's tooltip names the old path. */
export function fileStatus(status: DiffFile["status"], oldPath?: string): { letter: string; title: string; className: string } {
  const meta = LETTERS[status] ?? LETTERS.modified;
  return status === "renamed" && oldPath ? { ...meta, title: `Renamed from ${oldPath}` } : meta;
}

export function ChangeLetter({ file }: { file: Pick<DiffFile, "status" | "oldPath"> }) {
  const meta = fileStatus(file.status, file.oldPath);
  return (
    <span className="w-3.5 shrink-0 text-center font-mono text-[0.75rem] leading-none" data-change-letter="">
      <span className={meta.className} title={meta.title}>
        {meta.letter}
      </span>
    </span>
  );
}

export function Counts({ additions, deletions, className = "" }: { additions: number; deletions: number; className?: string }) {
  return (
    <span className={`shrink-0 whitespace-nowrap font-mono tabular-nums ${className}`} title={`${additions} added, ${deletions} removed`}>
      {additions > 0 && <span className="text-[var(--ok-ink)]">+{additions}</span>}
      {additions > 0 && deletions > 0 && " "}
      {deletions > 0 && <span className="text-[var(--warn)]">−{deletions}</span>}
    </span>
  );
}

/** A path that keeps its file name visible: the directory part takes the ellipsis. */
export function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return <span className="truncate">{path}</span>;
  return (
    <span className="flex min-w-0 items-center">
      <span className="truncate text-[var(--ink-soft)]">{path.slice(0, slash)}</span>
      <span className="max-w-full shrink-0 truncate">{path.slice(slash)}</span>
    </span>
  );
}

export function BinaryNotice() {
  return <div className="px-4 py-2.5 text-[0.8rem] text-[var(--muted)]">Binary file, content not shown. Comment on the whole file instead.</div>;
}
