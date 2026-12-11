import type { LucideIcon } from "lucide-react";

import { PIXEL_ICONS, type PixelIconName } from "@/lib/mascot/icons";
import { gridRuns } from "@/lib/mascot/engine";
import { cn } from "cn";

/**
 * Themed icon: renders the lucide icon AND its 16×16 pixel twin; CSS under
 * html[data-theme="pixel"] decides which one shows (no JS, no flash, SSR
 * identical). Both inherit currentColor + the same size classes.
 */
export function AppIcon({
  icon: Icon,
  pixel,
  className,
}: {
  icon: LucideIcon;
  pixel: PixelIconName;
  className?: string;
}) {
  return (
    <>
      <Icon aria-hidden className={cn("pi-lucide", className)} />
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        width={24}
        height={24}
        shapeRendering="crispEdges"
        fill="currentColor"
        className={cn("pi-pixel", className)}
      >
        {gridRuns(PIXEL_ICONS[pixel]).map((run) => (
          <rect
            key={`${run.x}-${run.y}`}
            x={run.x}
            y={run.y}
            width={run.w}
            height={1}
            opacity={run.c === "+" ? 0.45 : undefined}
          />
        ))}
      </svg>
    </>
  );
}
