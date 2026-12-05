// shadcn/ui's class helper: joins class names, and a later Tailwind class wins
// over an earlier one it conflicts with. From https://ui.shadcn.com (MIT).

import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
