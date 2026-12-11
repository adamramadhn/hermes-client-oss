"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Pin, Star } from "lucide-react";

import { SessionRow } from "@/components/shell/session-row";
import { AppIcon } from "@/components/theme/app-icon";
import type { PwaSession } from "@/lib/gateway/types";
import { cn } from "cn";

/** Rows shown before "Tampilkan n lainnya" — keeps the beranda compact. */
export const PINNED_VISIBLE = 4;

/**
 * "Disematkan" — pinned sessions above "Perlu perhatian". Plain grouped
 * rows like a day group (no frame: the amber attention frame stays the one
 * loud block); the heading carries the passive pixel label hook. Caller
 * renders it only when there is at least one pinned LIVE session.
 */
export function PinnedSection({
  sessions,
  size = "mobile",
  className,
}: {
  sessions: readonly PwaSession[];
  size?: "mobile" | "rail";
  className?: string;
}) {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const hidden = Math.max(0, sessions.length - PINNED_VISIBLE);
  const shown = expanded ? sessions : sessions.slice(0, PINNED_VISIBLE);

  return (
    <section aria-label="Disematkan" className={cn("flex flex-col gap-0.5", className)}>
      <h2
        data-pixel="label"
        className="flex items-center gap-1.5 pt-1 pr-2.5 pb-1 pl-3 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase"
      >
        <AppIcon icon={Pin} pixel="pin" className="size-3.5 text-accent-ink" />
        Disematkan
      </h2>
      {shown.map((session) => (
        <SessionRow
          key={session.id}
          session={session}
          size={size}
          active={pathname === `/s/${session.id}`}
          manageable
          lang="id"
          hidePinMark
        />
      ))}
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex h-11 items-center rounded-[10px] pr-2.5 pl-3 text-left text-[13px] font-medium text-text-secondary outline-none hover:bg-surface-2/70 hover:text-text-primary focus-visible:bg-surface-2/70 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? "Ciutkan" : `Tampilkan ${hidden} lainnya`}
        </button>
      )}
    </section>
  );
}

/**
 * Desktop beranda only (no list there — the rail is the list): favorites
 * that are NOT pinned, as one wrap of compact chips under the hero. A
 * shortcut row, not a second list; pinned ones are already above.
 */
export function FavoriteChips({ sessions, className }: { sessions: readonly PwaSession[]; className?: string }) {
  if (sessions.length === 0) return null;
  return (
    <section aria-label="Favorit" className={cn("flex flex-col gap-1.5", className)}>
      <h2
        data-pixel="label"
        className="flex items-center gap-1.5 px-3 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase"
      >
        <AppIcon icon={Star} pixel="star" className="size-3.5 fill-current text-accent-ink" />
        Favorit
      </h2>
      <ul className="flex flex-wrap gap-2 px-1.5">
        {sessions.map((session) => (
          <li key={session.id} className="min-w-0 max-w-full">
            <Link
              href={`/s/${session.id}`}
              data-pixel="square"
              title={session.title}
              className="flex h-9 max-w-[16rem] items-center gap-1.5 rounded-full border border-border bg-surface-1 px-3 text-[13px] text-text-secondary outline-none transition-colors hover:bg-surface-2 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{session.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
