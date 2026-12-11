"use client";

import { useState } from "react";
import {
  Bot,
  ChevronRight,
  FilePen,
  FilePlus,
  Loader2,
  Terminal,
  X,
} from "lucide-react";

import type { ActivityGroupData, ActivityItem, ActivityItemIcon } from "@/lib/mock";
import { cn } from "cn";

const ICONS: Record<ActivityItemIcon, React.ReactNode> = {
  terminal: <Terminal className="size-[14px]" aria-hidden />,
  "file-edit": <FilePen className="size-[14px]" aria-hidden />,
  "file-new": <FilePlus className="size-[14px]" aria-hidden />,
  bot: <Bot className="size-[14px]" aria-hidden />,
};

function itemVisual(item: ActivityItem): { icon: React.ReactNode; labelClass: string } {
  switch (item.status) {
    case "ok":
      return { icon: <span className="text-status-connected">{ICONS[item.icon]}</span>, labelClass: "text-text-secondary" };
    case "error":
      return { icon: <span className="text-status-error">{ICONS[item.icon]}</span>, labelClass: "text-status-error" };
    case "running":
      return {
        icon: <Loader2 className="size-[14px] animate-spin text-status-working" aria-hidden />,
        labelClass: "text-text-secondary",
      };
  }
}

/**
 * Collapsed activity summary ("Ran 3 commands · 2 file edits · 42s") that
 * expands to an itemized log with a hide-successful filter.
 */
export function ActivityGroup({
  activity,
  defaultOpen = false,
}: {
  activity: ActivityGroupData;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [hideSuccessful, setHideSuccessful] = useState(false);

  const visibleItems = hideSuccessful
    ? activity.items.filter((item) => item.status !== "ok")
    : activity.items;

  return (
    <div className="flex w-full flex-col gap-1.5">
      {/* Summary row */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-9 w-full items-center gap-2.5 rounded-lg border border-border px-3 text-left outline-none transition-colors hover:bg-surface-2/50 focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Terminal className="size-[15px] shrink-0 text-text-tertiary" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[13px] text-text-secondary">
          {activity.summary}
        </span>
        <ChevronRight
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-text-tertiary transition-transform duration-150",
            open && "rotate-90"
          )}
        />
      </button>

      {/* Itemized log */}
      {open && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-code-bg p-2.5">
          <label className="flex cursor-pointer items-center gap-2 px-0.5 select-none">
            <input
              type="checkbox"
              checked={hideSuccessful}
              onChange={(event) => setHideSuccessful(event.target.checked)}
              className="size-3.5 cursor-pointer accent-primary outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            />
            <span className="text-xs text-text-secondary">Hide successful</span>
          </label>
          <div className="flex flex-col gap-1.5">
            {visibleItems.length === 0 ? (
              <p className="px-0.5 text-xs text-text-tertiary">
                All {activity.items.length} items hidden — everything succeeded.
              </p>
            ) : (
              visibleItems.map((item) => {
                const { icon, labelClass } = itemVisual(item);
                return (
                  <div
                    key={`${item.time}-${item.label}`}
                    className="flex items-center gap-2.5"
                  >
                    <span className="font-mono text-[11px] whitespace-nowrap text-text-tertiary">
                      {item.time}
                    </span>
                    {icon}
                    <span className={cn("min-w-0 flex-1 truncate text-[13px]", labelClass)}>
                      {item.label}
                    </span>
                    {item.status === "error" && (
                      <X className="size-3.5 shrink-0 text-status-error" aria-label="Failed" />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
