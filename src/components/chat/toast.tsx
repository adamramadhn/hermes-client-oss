"use client";

import { useEffect } from "react";

export function Toast({
  message,
  onDone,
}: {
  message: string | null;
  onDone: () => void;
}) {
  useEffect(() => {
    if (!message) return;
    // Longer notices (voice errors) stay up long enough to read.
    const timer = window.setTimeout(onDone, Math.min(6000, Math.max(1900, message.length * 45)));
    return () => window.clearTimeout(timer);
  }, [message, onDone]);

  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+64px)] z-50 flex justify-center px-4"
    >
      <div className="animate-in fade-in slide-in-from-top-2 max-w-full rounded-full text-center text-pretty border border-border-strong bg-surface-3 px-3.5 py-2 text-xs font-medium text-text-primary shadow-lg">
        {message}
      </div>
    </div>
  );
}
