// The dock's theme button: one click steps System → Light → Dark → System
// (lib/theme.ts). Its icon is the theme now (a screen for System, a sun, a
// moon); its tooltip says it and what a click picks. Written for roast; the
// sun and moon follow Plannotator's packages/ui/components/ModeToggle.tsx
// (MIT OR Apache-2.0), as lucide icons in a dock button instead of a menu.

import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { nextTheme, THEME_LABEL, useTheme } from "../lib/theme.ts";
import { dockItem } from "./hud/index.ts";
import { Tip } from "./ui/tooltip.tsx";

const ICON = { system: Monitor, light: Sun, dark: Moon } as const;

export function ThemeButton() {
  const { choice, cycle } = useTheme();
  const Icon = ICON[choice];
  return (
    <Tip label={`Theme: ${THEME_LABEL[choice]} · click for ${THEME_LABEL[nextTheme(choice)]}`}>
      <button type="button" aria-label={`Theme: ${THEME_LABEL[choice]}`} data-theme-toggle data-theme-choice={choice} onClick={cycle} className={cn(dockItem, "w-9")}>
        <Icon />
      </button>
    </Tip>
  );
}
