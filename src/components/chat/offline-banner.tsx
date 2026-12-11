"use client";

import { WifiOff } from "lucide-react";

export function OfflineBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="status"
      className="flex w-full items-center gap-2.5 rounded-[10px] border border-border bg-surface-1 px-3 py-2.5"
    >
      <WifiOff className="size-[18px] shrink-0 text-status-approval" aria-hidden />
      <span className="min-w-0 flex-1 text-[13px] text-text-secondary">
        Offline — messages will queue and send when you reconnect.
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="touch-hit shrink-0 rounded-md px-2 py-1 text-xs font-medium text-accent-link transition-colors hover:bg-surface-2"
      >
        Retry
      </button>
    </div>
  );
}
