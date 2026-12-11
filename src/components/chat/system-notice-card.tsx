"use client";

import { useId, useState } from "react";
import { BellDot, ChevronRight, Loader2, Users, X } from "lucide-react";

import type { InternalNotice } from "@/lib/gateway/internal-notice";
import { TruncatedPre } from "@/components/chat/turn-activity";
import { cn } from "cn";

/**
 * Compact, collapsed-by-default card for an internal gateway notification
 * (background process finished, subagent result, heartbeat). It sits on the
 * agent side of the timeline, styled like the "Worked for …" activity row —
 * never as the user's right-aligned bubble.
 */
export function SystemNoticeCard({ notice, time }: { notice: InternalNotice; time?: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const expandable = !!(notice.command || notice.output);

  const icon = notice.failed ? (
    <X aria-hidden className="size-3.5 shrink-0 text-status-error" />
  ) : notice.kind === "heartbeat" ? (
    <Loader2 aria-hidden className="size-3.5 shrink-0 text-status-working" />
  ) : notice.kind === "delegation" ? (
    <Users aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
  ) : (
    <BellDot aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
  );

  const ariaLabel = `Notifikasi sistem Hermes: ${notice.label}${notice.summary ? ` — ${notice.summary}` : ""}`;
  const header = (
    <>
      {icon}
      <span className={cn("shrink-0", notice.failed && "text-status-error")}>{notice.label}</span>
      {notice.summary && (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span aria-hidden className="text-text-tertiary/60">
            ·
          </span>
          <span className="min-w-0 truncate font-mono text-[12px]">{notice.summary}</span>
        </span>
      )}
      {!notice.summary && <span className="flex-1" />}
      {time && <span className="shrink-0 text-xs text-text-tertiary/80">{time}</span>}
    </>
  );

  return (
    <div role="group" aria-label={ariaLabel} className="flex w-full min-w-0 flex-col" data-notice-kind={notice.kind}>
      {expandable ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={`${open ? "Sembunyikan" : "Tampilkan"} detail ${notice.label.toLowerCase()}`}
          className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[13px] text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {header}
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90"
            )}
          />
        </button>
      ) : (
        <div className="flex h-8 w-full min-w-0 items-center gap-2 px-1.5 text-[13px] text-text-tertiary">{header}</div>
      )}

      {open && expandable && (
        <div id={bodyId} className="mt-0.5 ml-[13px] flex min-w-0 flex-col gap-2 border-l border-border pb-1 pl-2">
          {notice.command && (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="px-0.5 text-[11px] font-medium tracking-wide text-text-tertiary uppercase">Perintah</span>
              <TruncatedPre text={notice.command} maxLines={6} maxChars={600} />
            </div>
          )}
          {notice.output && (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="px-0.5 text-[11px] font-medium tracking-wide text-text-tertiary uppercase">
                {notice.kind === "process" ? `Output${notice.exitCode !== undefined ? ` · exit ${notice.exitCode}` : ""}` : "Detail"}
              </span>
              <TruncatedPre text={notice.output} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
