import { gridRuns, type SkyGrid } from "@/lib/home/sky";
import { cn } from "cn";

/**
 * Static 20×20 pixel prop as SVG (one rect per horizontal run, crisp edges).
 * No canvas / no rAF — decorative, aria-hidden.
 */
export function PixelSprite({
  rows,
  colors,
  size,
  className,
}: {
  rows: SkyGrid;
  colors: Record<string, string>;
  size: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className={cn("pointer-events-none shrink-0", className)}
    >
      {gridRuns(rows).map((run) => (
        <rect key={`${run.x}-${run.y}`} x={run.x} y={run.y} width={run.w} height={1} fill={colors[run.c]} />
      ))}
    </svg>
  );
}
