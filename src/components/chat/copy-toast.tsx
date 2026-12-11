"use client";

import { useSyncExternalStore } from "react";
import { Check } from "lucide-react";

import { getCopyToastMessage, subscribeCopyToast } from "@/lib/tap-copy";

/**
 * Host toast "Tersalin" untuk tap-to-copy (dipasang oleh MarkdownMessage,
 * satu sumber untuk live + persisted + mock). State ada di module store —
 * beberapa host yang mounted menampilkan pesan yang identik bertumpuk.
 */
export function CopyToast() {
  const message = useSyncExternalStore(subscribeCopyToast, getCopyToastMessage, () => null);
  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+64px)] z-50 flex justify-center px-4"
    >
      <div className="animate-in fade-in slide-in-from-top-2 flex items-center gap-1.5 rounded-full border border-border-strong bg-surface-3 px-3.5 py-2 text-xs font-medium text-text-primary shadow-lg">
        <Check className="size-3.5 shrink-0 text-status-connected" aria-hidden />
        {message}
      </div>
    </div>
  );
}
