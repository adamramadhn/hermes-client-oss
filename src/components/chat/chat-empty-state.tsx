"use client";

import { Feather, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Centered empty timeline: what this is + one next action (focus the
 * composer). Offline gets its own copy and no action.
 */
export function ChatEmptyState({ offline = false }: { offline?: boolean }) {
  return (
    <div className="flex min-h-[45dvh] flex-col items-center justify-center gap-3 px-6 text-center">
      <span
        aria-hidden
        className="flex size-10 items-center justify-center rounded-[12px] bg-surface-2 text-text-secondary"
      >
        {offline ? <WifiOff className="size-5" /> : <Feather className="size-5 text-accent-ink" />}
      </span>
      <div className="flex flex-col gap-1">
        <p className="text-[15px] font-semibold text-balance text-text-primary">
          {offline ? "Transcript unavailable offline" : "Start the conversation"}
        </p>
        <p className="max-w-[32ch] text-[13px] leading-5 text-pretty text-text-secondary">
          {offline
            ? "It loads again as soon as the gateway reconnects."
            : "Ask Hermes anything. Replies, tool activity and files show up here."}
        </p>
      </div>
      {!offline && (
        <Button
          type="button"
          variant="outline"
          className="mt-1 h-9 rounded-[10px] border-border-strong bg-transparent px-3.5 text-[13px] text-text-primary"
          onClick={() => {
            document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Hermes"]')?.focus();
          }}
        >
          Write a message
        </Button>
      )}
    </div>
  );
}
