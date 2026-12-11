"use client";

import { MascotCat } from "@/components/mascot/mascot-cat";
import { greetingState } from "@/lib/mascot/presence";

/**
 * Empty-session greeting: the mascot waves from the visual center of the chat
 * area (an absolute layer over the timeline, so it centers on the real
 * visible height — keyboard open or not — and never covers the rail/list,
 * which live outside this column). Non-interactive: taps fall through.
 * 120px = 6× the 20px grid (integer scale keeps pixels crisp); 80px (4×) on
 * short viewports, and the hint drops out when space is really tight.
 */
export function MascotGreeting({ typing }: { typing: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden px-6">
      <div className="flex flex-col items-center gap-3 text-center motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
        <MascotCat state={greetingState(typing)} size={120} className="[@media(max-height:560px)]:!size-20" />
        <div className="flex flex-col gap-1">
          <p className="text-[17px] font-semibold text-balance text-text-primary">Halo! Ada yang bisa dibantu?</p>
          <p className="max-w-[32ch] text-[13px] leading-5 text-pretty text-text-secondary [@media(max-height:420px)]:hidden">
            Tanya apa saja — ketik di bawah atau pakai suara.
          </p>
        </div>
      </div>
    </div>
  );
}
