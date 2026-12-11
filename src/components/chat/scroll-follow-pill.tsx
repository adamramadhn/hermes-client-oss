import { ArrowDown } from "lucide-react";

import { updatesLabel } from "@/lib/chat/scroll-follow";
import { cn } from "cn";

/* Floating pill above the composer while the timeline is detached from the
   bottom: "N pembaruan baru" (or "Ke pesan terbaru" with nothing new).
   Tap = smooth-scroll down and resume auto-follow. */
export function ScrollFollowPill({
  visible,
  count,
  onJump,
}: {
  visible: boolean;
  count: number;
  onJump: () => void;
}) {
  if (!visible) return null;
  const label = updatesLabel(count);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center px-4">
      <button
        type="button"
        data-pixel="button"
        onClick={onJump}
        className={cn(
          "pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border-strong bg-surface-3 px-4 text-[13px] font-medium text-text-primary shadow-lg shadow-black/30",
          "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2",
          "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98]"
        )}
      >
        {count > 0 && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />}
        <span>{label}</span>
        <ArrowDown aria-hidden className="size-4 shrink-0" />
      </button>
    </div>
  );
}
