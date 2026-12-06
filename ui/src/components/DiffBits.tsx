// Small pieces of the diff view's file headers. Adapted from Plannotator
// (https://github.com/backnotprop/plannotator):
//   - `Counts`: `DiffCounts` in packages/ui/components/DiffFileTree.tsx and
//     packages/review-editor/components/HeaderTotals.tsx (+n −n, add-only rows leave no gap)
//   - `BinaryNotice`: packages/review-editor/components/BinaryFileNotice.tsx (its wording)
// Cut down and restyled with roast's colours. Licence: MIT OR Apache-2.0.

export function Counts({ additions, deletions, className = "" }: { additions: number; deletions: number; className?: string }) {
  return (
    <span className={`shrink-0 whitespace-nowrap tabular-nums ${className}`} title={`${additions} added, ${deletions} removed`}>
      {additions > 0 && <span className="text-ok-foreground">+{additions}</span>}
      {additions > 0 && deletions > 0 && " "}
      {deletions > 0 && <span className="text-destructive">−{deletions}</span>}
    </span>
  );
}

export function BinaryNotice() {
  return <div className="px-4 py-2.5 text-[13px] text-muted-foreground">Binary file, content not shown. Comment on the whole file instead.</div>;
}
