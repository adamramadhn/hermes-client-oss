"use client";

import { useState } from "react";
import { Bot, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "cn";
import type { Subagent } from "@/lib/mock";
import { Card } from "@/components/ui/card";

/**
 * Inline subagent card: name + pulsing working dot, lineage row, and an
 * expandable live-stream body.
 */
export function SubagentCard({
  subagent,
  defaultExpanded = false,
  className,
}: {
  subagent: Subagent;
  defaultExpanded?: boolean;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const working = subagent.status === "working";

  return (
    <Card
      size="sm"
      className={cn(
        "w-full gap-2.5 rounded-[10px] bg-surface-1 py-3 ring-border",
        className
      )}
    >
      <div className="flex items-center gap-2 px-3.5">
        <span
          aria-hidden
          className={cn(
            "flex size-3.5 shrink-0 items-center justify-center rounded-full",
            working ? "bg-status-working/20" : "bg-status-connected/20"
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              working ? "animate-pulse bg-status-working" : "bg-status-connected"
            )}
          />
        </span>
        <Bot className="size-[15px] shrink-0 text-text-secondary" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-primary">
          {subagent.name}
        </span>
        <span
          className={cn(
            "text-xs",
            working ? "text-status-working" : "text-status-connected"
          )}
        >
          {working ? "Working" : "Done"}
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse subagent" : "Expand subagent"}
          className="rounded p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {expanded ? (
            <ChevronUp className="size-4 text-text-tertiary" aria-hidden />
          ) : (
            <ChevronDown className="size-4 text-text-tertiary" aria-hidden />
          )}
        </button>
      </div>
      <p className="px-3.5 text-xs text-text-tertiary">{subagent.lineage}</p>
      {expanded && subagent.stream.length > 0 && (
        <div className="mx-3.5 flex flex-col gap-1.5 rounded-lg bg-code-bg p-3">
          {subagent.stream.slice(0, -1).map((line) => (
            <p key={line} className="text-[13px] leading-5 text-text-primary/90">
              {line}
            </p>
          ))}
          <div className="flex items-center gap-0.5">
            <span className="text-[13px] whitespace-nowrap text-text-primary/90">
              {subagent.stream[subagent.stream.length - 1]}
            </span>
            <span
              aria-hidden
              className="h-[15px] w-[7px] animate-pulse rounded-[1px] bg-primary"
            />
          </div>
        </div>
      )}
    </Card>
  );
}
