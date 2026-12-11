"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Folder, ShieldAlert, TriangleAlert, X } from "lucide-react";

import type { ApprovalData } from "@/lib/mock";
import { isDestructiveCommand } from "@/lib/chat-utils";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

const HOLD_MS = 1200;

export type ApprovalDecision = string | null;

export interface ApprovalCardProps {
  approval: ApprovalData;
  /**
   * Real-gateway mode: the parent owns the decision lifecycle (RPC +
   * approval.settled) and unmounts the card once settled; the card only
   * renders the pending state and calls onDecide.
   */
  onDecide?: (choice: string) => void;
  busy?: boolean;
  error?: string | null;
  className?: string;
}

const CHOICE_LABEL: Record<string, string> = {
  once: "Approve",
  deny: "Decline",
  session: "Approve for session",
  always: "Always approve",
};

/** Human label for a decided card. */
function decisionLabel(choice: string): string {
  if (choice === "deny") return "Declined";
  if (choice === "settled") return "Resolved";
  if (choice === "once" || choice === "session" || choice === "always") return "Approved";
  return `Decided: ${choice}`;
}

/**
 * Approval card (frames mobile-approval + the real `approval.request` event):
 * amber-bordered, mono command, file path row, Decline / Approve. Destructive
 * commands require hold-to-confirm (~1.2s) before approving. In demo mode it
 * collapses once decided locally; in real-gateway mode the parent unmounts it
 * once settled (`approval.settled` / own decision).
 */
export function ApprovalCard({
  approval,
  onDecide,
  busy = false,
  error = null,
  className,
}: ApprovalCardProps) {
  const [localDecision, setLocalDecision] = useState<ApprovalDecision>(null);
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const frame = useRef<number | null>(null);
  const startedAt = useRef(0);

  // Only demo mode (no onDecide) collapses in place.
  const decided = localDecision;
  const destructive = approval.destructive || isDestructiveCommand(approval.command);

  // Extra positive choices the gateway offers ("session", "always").
  const extraChoices = (approval.choices ?? []).filter((c) => !["once", "deny"].includes(c));

  const stopHold = () => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    setHolding(false);
    setProgress(0);
  };

  useEffect(() => stopHold, []);

  const decide = (choice: string) => {
    stopHold();
    if (decided) return;
    if (onDecide) {
      onDecide(choice);
      return;
    }
    setLocalDecision(choice);
  };

  const startHold = () => {
    if (decided || busy || !destructive || holding) return;
    setHolding(true);
    startedAt.current = performance.now();
    const tick = (now: number) => {
      const ratio = Math.min((now - startedAt.current) / HOLD_MS, 1);
      setProgress(ratio);
      if (ratio >= 1) {
        stopHold();
        decide("once");
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      startHold();
    }
  };

  const onKeyUp = (event: React.KeyboardEvent) => {
    if (event.key === " " || event.key === "Enter") stopHold();
  };

  // ----- Decided (collapsed) state -------------------------------------
  if (decided) {
    const approved = decided !== "deny";
    return (
      <div
        data-pixel="frame"
        role="status"
        className={cn(
          "flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2.5",
          approved && decided !== "settled"
            ? "border-status-connected/40 bg-status-connected/5"
            : "border-border bg-surface-1",
          className
        )}
      >
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full",
            approved && decided !== "settled"
              ? "bg-status-connected/15 text-status-connected"
              : "bg-surface-3 text-text-tertiary"
          )}
        >
          {approved && decided !== "settled" ? (
            <Check className="size-3" aria-hidden />
          ) : (
            <X className="size-3" aria-hidden />
          )}
        </span>
        <span
          className={cn(
            "text-[13px] font-medium",
            approved && decided !== "settled" ? "text-status-connected" : "text-text-secondary"
          )}
        >
          {decisionLabel(decided)}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-tertiary">
          {approval.command}
        </span>
      </div>
    );
  }

  const approveChoice = approval.choices?.includes("once") ? "once" : "once";

  // ----- Pending state --------------------------------------------------
  return (
    <div
      data-pixel="frame"
      className={cn(
        "flex w-full flex-col gap-3.5 rounded-[12px] border border-status-approval/35 bg-status-approval/5 p-4",
        className
      )}
    >
      <div className="flex items-center gap-2.5">
        <span data-pixel="square" className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-approval/10 text-status-approval">
          <ShieldAlert className="size-[15px]" aria-hidden />
        </span>
        <span className="min-w-0 flex-1 text-[15px] font-semibold text-text-primary">
          {approval.title}
        </span>
      </div>

      <div data-pixel="square" className="flex w-full items-start gap-2 rounded-lg border border-border bg-code-bg px-3 py-2.5">
        <span aria-hidden className="font-mono text-[13px] leading-5 text-text-tertiary">
          $
        </span>
        <code className="min-w-0 flex-1 font-mono text-[13px] leading-5 break-words whitespace-pre-wrap text-text-primary">
          {approval.command}
        </code>
      </div>

      {approval.description && (
        <p className="text-[13px] leading-5 text-text-secondary">{approval.description}</p>
      )}

      {approval.target && (
        <div className="flex items-center gap-1.5">
          <Folder className="size-[13px] shrink-0 text-text-secondary" aria-hidden />
          <span className="min-w-0 truncate font-mono text-xs text-text-secondary">
            {approval.target}
          </span>
        </div>
      )}

      <div className="flex w-full gap-2.5">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => decide("deny")}
          data-pixel="button"
          className="h-10 flex-1 rounded-[10px] border-border-strong bg-transparent text-[15px] font-medium text-text-primary hover:bg-surface-2 in-data-[theme=pixel]:bg-surface-2 in-data-[theme=pixel]:hover:bg-surface-3"
        >
          Decline
        </Button>
        <Button
          disabled={busy}
          onClick={destructive ? undefined : () => decide(approveChoice)}
          onPointerDown={destructive ? startHold : undefined}
          onPointerUp={destructive ? stopHold : undefined}
          onPointerLeave={destructive ? stopHold : undefined}
          onPointerCancel={destructive ? stopHold : undefined}
          onKeyDown={destructive ? onKeyDown : undefined}
          onKeyUp={destructive ? onKeyUp : undefined}
          onContextMenu={(event) => destructive && event.preventDefault()}
          data-pixel="button"
          aria-label={
            destructive ? "Hold to approve — destructive command" : "Approve command"
          }
          className="relative h-10 flex-1 touch-none overflow-hidden rounded-[10px] bg-primary text-[15px] font-semibold text-on-accent select-none hover:bg-accent-hover"
        >
          {holding && (
            <span
              aria-hidden
              className="absolute inset-y-0 left-0 bg-accent-hover"
              style={{ width: `${progress * 100}%` }}
            />
          )}
          <span className="relative flex items-center gap-1.5">
            <Check className="size-4" aria-hidden />
            {busy
              ? "Sending…"
              : destructive
                ? holding
                  ? "Keep holding…"
                  : "Hold to approve"
                : "Approve"}
          </span>
        </Button>
      </div>

      {extraChoices.length > 0 && (
        <div className="flex w-full flex-wrap gap-1.5">
          {extraChoices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={busy}
              onClick={() => decide(choice)}
              data-pixel="button"
              className="rounded-full border border-border px-2.5 py-1 text-xs [--pixel-step:2px] font-medium text-text-secondary outline-none transition-colors hover:bg-surface-2 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 in-data-[theme=pixel]:bg-surface-2 in-data-[theme=pixel]:hover:bg-surface-3"
            >
              {CHOICE_LABEL[choice] ?? choice}
            </button>
          ))}
        </div>
      )}

      {error && (
        <p className="flex items-center gap-1.5 text-[11px] text-status-error">
          <X className="size-3 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {destructive && (
        <p className="flex items-start gap-1.5 text-xs text-pretty text-status-approval">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
          Destructive command — hold Approve for ~1.2s to confirm.
        </p>
      )}
    </div>
  );
}
