// A PDF page or an image while it loads: a toolbar and a page-shaped
// placeholder (shadcn/ui Skeleton). Written for roast.

import { Skeleton } from "./ui/skeleton.tsx";

export function PageSkeleton() {
  return (
    <div className="min-w-0" role="status">
      <span className="sr-only">Loading…</span>
      <Skeleton className="mb-4 h-10 w-72 max-w-full rounded-lg" />
      <Skeleton className="aspect-[612/792] w-full max-w-[640px] rounded-sm" />
    </div>
  );
}
