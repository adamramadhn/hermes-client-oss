"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  Brain,
  Check,
  ChevronRight,
  Circle,
  CircleStop,
  Loader2,
  X,
} from "lucide-react";

import {
  formatElapsed,
  summarize,
  type NoteStep,
  type StepStatus,
  type ThoughtStep,
  type ToolStep,
  type TurnActivity,
} from "@/lib/turn-activity/model";
import { ClarifyRecap } from "@/components/chat/clarify-card";
import { cn } from "cn";

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

/** Ticks once a second while `active` (live "Working for 12s"). */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const SPIN = "motion-safe:animate-spin";

function StatusIcon({ status, live, className }: { status: StepStatus; live: boolean; className?: string }) {
  if (status === "running") {
    return live ? (
      <Loader2 aria-label="Running" className={cn("size-3.5 shrink-0 text-status-working", SPIN, className)} />
    ) : (
      // History tail: the call never reported back (or the turn is still going elsewhere).
      <Circle aria-label="No result" className={cn("size-3 shrink-0 text-text-tertiary", className)} />
    );
  }
  if (status === "error") {
    return <X aria-label="Failed" className={cn("size-3.5 shrink-0 text-status-error", className)} />;
  }
  return <Check aria-label="Done" className={cn("size-3.5 shrink-0 text-status-connected", className)} />;
}

function DiffCount({ added, removed }: { added?: number; removed?: number }) {
  if (!added && !removed) return null;
  return (
    <span className="shrink-0 font-mono text-[11px] tabular-nums">
      <span className="text-status-connected">+{added ?? 0}</span>{" "}
      <span className="text-status-error">−{removed ?? 0}</span>
    </span>
  );
}

/** Monospace block truncated to a few lines with a "Show more" toggle. */
export function TruncatedPre({
  text,
  maxLines = 12,
  maxChars = 1200,
  className,
  render,
}: {
  text: string;
  maxLines?: number;
  maxChars?: number;
  className?: string;
  /** Custom line renderer (diffs). */
  render?: (visible: string) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n");
  const tooLong = lines.length > maxLines || text.length > maxChars;
  let visible = text;
  if (!expanded && tooLong) {
    visible = lines.slice(0, maxLines).join("\n");
    if (visible.length > maxChars) visible = `${visible.slice(0, maxChars)}…`;
  }
  return (
    <div className="flex min-w-0 flex-col">
      <pre
        className={cn(
          "max-w-full overflow-x-auto rounded-md bg-code-bg px-2.5 py-2 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap break-words text-text-secondary",
          className
        )}
      >
        {render ? render(visible) : visible}
      </pre>
      {tooLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 self-start rounded px-1 text-[12px] text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {expanded ? "Show less" : `Show more (${lines.length} lines)`}
        </button>
      )}
    </div>
  );
}

function renderDiff(visible: string) {
  return visible.split("\n").map((line, index) => {
    const tone =
      line.startsWith("+") && !line.startsWith("+++")
        ? "text-status-connected"
        : line.startsWith("-") && !line.startsWith("---")
          ? "text-status-error"
          : line.startsWith("@@")
            ? "text-text-tertiary"
            : undefined;
    return (
      <span key={index} className={cn("block", tone)}>
        {line || " "}
      </span>
    );
  });
}

function verbFor(step: ToolStep): string {
  if (step.tool === "clarify") return "Bertanya";
  switch (step.kind) {
    case "command":
      return step.tool === "execute_code" ? "Ran code" : "Ran";
    case "edit":
      return step.tool === "skill_manage" ? "Updated skill" : "Edited";
    case "create":
      return "Created";
    case "write":
      return "Wrote";
    case "read":
      return "Read";
    case "search":
      return "Searched";
    case "web":
      return step.tool === "web_search" ? "Searched web" : step.tool === "web_extract" ? "Fetched" : "Browsed";
    case "agent":
      return "Delegated";
    default:
      return step.tool;
  }
}

/* ------------------------------------------------------------------ */
/* Entry rows                                                          */
/* ------------------------------------------------------------------ */

function ToolStepRow({ step, live }: { step: ToolStep; live: boolean }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const verb = verbFor(step);
  const showLabel = step.label && step.label !== step.tool;
  // clarify: the question + choices render as a ClarifyRecap under the block,
  // so the row itself has no (JSON) detail to expand.
  const input = step.clarify?.length ? undefined : step.input;
  const hasDetail = !!(input || step.output || step.diff || step.log?.length || step.progress);
  const elapsed = formatElapsed(step.durationMs);
  const mono = step.kind === "command";

  return (
    <li className="flex min-w-0 flex-col">
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={hasDetail ? open : undefined}
        aria-controls={hasDetail ? detailId : undefined}
        className="group/step flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none enabled:hover:bg-surface-2/50 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default"
      >
        <StatusIcon status={step.status} live={live} />
        <span className="shrink-0 text-[13px] text-text-secondary">{verb}</span>
        {showLabel && (
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-text-tertiary",
              mono ? "font-mono text-[12px]" : "text-[13px]"
            )}
            title={step.label}
          >
            {step.label}
          </span>
        )}
        {!showLabel && <span className="flex-1" />}
        <DiffCount added={step.added} removed={step.removed} />
        {typeof step.exitCode === "number" && step.exitCode !== 0 && (
          <span className="shrink-0 font-mono text-[11px] text-status-error">exit {step.exitCode}</span>
        )}
        {elapsed && (
          <span className="shrink-0 font-mono text-[11px] text-text-tertiary tabular-nums">
            {step.approx ? "~" : ""}
            {elapsed}
          </span>
        )}
        {hasDetail && (
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-text-tertiary transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90"
            )}
          />
        )}
      </button>

      {/* Live progress line stays visible without expanding. */}
      {step.status === "running" && live && (step.progress || step.log?.length) && !open && (
        <p className="truncate pl-[30px] text-[12px] text-text-tertiary">
          {step.progress ?? step.log?.[step.log.length - 1]}
        </p>
      )}

      {open && hasDetail && (
        <div id={detailId} className="flex min-w-0 flex-col gap-1.5 pt-1 pb-2 pl-[30px]">
          {input && (
            <TruncatedPre
              text={step.kind === "command" ? `$ ${input}` : input}
              maxLines={step.kind === "command" ? 8 : 10}
            />
          )}
          {step.files && step.files.length > 0 && step.kind !== "command" && (
            <p className="truncate font-mono text-[11px] text-text-tertiary" title={step.files.join("\n")}>
              {step.files.join(", ")}
            </p>
          )}
          {step.diff && <TruncatedPre text={step.diff} maxLines={16} maxChars={2400} render={renderDiff} />}
          {step.log && step.log.length > 0 && (
            <TruncatedPre text={step.log.join("\n")} maxLines={6} />
          )}
          {step.progress && step.status === "running" && (
            <p className="text-[12px] text-text-tertiary">{step.progress}</p>
          )}
          {step.output && (
            <TruncatedPre
              text={step.output}
              className={cn(step.status === "error" && "text-status-error/90")}
            />
          )}
        </div>
      )}
    </li>
  );
}

function ThoughtRow({ thought, streaming }: { thought: ThoughtStep; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const flat = thought.text.replace(/\s+/g, " ").trim();
  // While streaming, the collapsed row previews the newest words.
  const preview = streaming ? flat.slice(-140) : flat.slice(0, 140);

  return (
    <li className="flex min-w-0 flex-col">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={detailId}
        className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-surface-2/50 focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Brain aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        <span className="shrink-0 text-[13px] text-text-secondary">{streaming ? "Thinking" : "Thought"}</span>
        {!open && (
          <span className="min-w-0 flex-1 truncate text-[13px] text-text-tertiary/80 italic">
            {streaming && flat.length > 140 ? "…" : ""}
            {preview}
          </span>
        )}
        {open && <span className="flex-1" />}
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-text-tertiary transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
      </button>
      {open && (
        <div id={detailId} className="pt-0.5 pb-2 pl-[30px]">
          <ThoughtText text={thought.text} />
        </div>
      )}
    </li>
  );
}

function ThoughtText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const tooLong = text.length > 1600;
  return (
    <div className="flex flex-col">
      <p className="border-l-2 border-border pl-2.5 text-[13px] leading-[1.6] whitespace-pre-wrap text-text-tertiary italic">
        {tooLong && !expanded ? `${text.slice(0, 1600)}…` : text}
      </p>
      {tooLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 self-start rounded px-1 text-[12px] text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function NoteRow({ note }: { note: NoteStep }) {
  return (
    <li className="px-1.5 py-1">
      <p className="line-clamp-4 text-[13px] leading-[1.55] whitespace-pre-wrap text-text-secondary">{note.text}</p>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Block                                                               */
/* ------------------------------------------------------------------ */

/**
 * T3-style turn activity: one muted line ("✓ Worked for 1m 24s · 2 commands ·
 * 3 files · +305 −130") that expands to the chronological step list. Open
 * while the turn runs; collapses to the summary when it completes.
 */
export function TurnActivityBlock({
  activity,
  liveClarify = false,
}: {
  activity: TurnActivity;
  /** A live, answerable ClarifyCard is on screen — don't repeat its running
   *  question here. */
  liveClarify?: boolean;
}) {
  const running = activity.running;
  const [open, setOpen] = useState(running);
  const wasRunning = useRef(running);
  const bodyId = useId();

  useEffect(() => {
    if (running && !wasRunning.current) setOpen(true);
    if (!running && wasRunning.current) setOpen(false);
    wasRunning.current = running;
  }, [running]);

  const now = useNow(running);
  const summary = summarize(activity);
  const onlyThoughts = summary.steps === 0;
  const end = activity.endedAt ?? (running ? now : undefined);
  const elapsedMs =
    activity.startedAt !== undefined && end !== undefined ? Math.max(0, end - activity.startedAt) : undefined;
  const elapsed = formatElapsed(elapsedMs);

  let headline: string;
  if (running) headline = `${onlyThoughts ? "Thinking" : "Working"}${elapsed ? ` for ${elapsed}` : "…"}`;
  else if (activity.status === "interrupted") headline = `Stopped${elapsed ? ` after ${elapsed}` : ""}`;
  else headline = `${onlyThoughts ? "Thought" : "Worked"}${elapsed ? ` for ${elapsed}` : ""}`;

  const chips: React.ReactNode[] = [];
  if (summary.commands > 0) chips.push(`${summary.commands} command${summary.commands === 1 ? "" : "s"}`);
  if (summary.files > 0) chips.push(`${summary.files} file${summary.files === 1 ? "" : "s"}`);
  const otherSteps = summary.steps - summary.commands - countEdits(activity);
  if (otherSteps > 0 && chips.length === 0) chips.push(`${summary.steps} step${summary.steps === 1 ? "" : "s"}`);
  else if (otherSteps > 0) chips.push(`${otherSteps} other`);
  if (summary.added || summary.removed) {
    chips.push(<DiffCount key="diff" added={summary.added} removed={summary.removed} />);
  }
  if (summary.failed > 0) {
    chips.push(
      <span key="failed" className="text-status-error">
        {summary.failed} failed
      </span>
    );
  }

  // clarify questions stay readable even when the block is collapsed (a
  // finished turn collapses to its summary line).
  const clarifySteps = activity.entries.filter(
    (entry): entry is ToolStep =>
      entry.type === "tool" && !!entry.clarify?.length && !(liveClarify && entry.status === "running")
  );

  const lastEntry = activity.entries[activity.entries.length - 1];
  const showHint = running && summary.running === 0 && lastEntry?.type !== "thought";

  return (
    <div className="flex w-full min-w-0 flex-col">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[13px] text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {running ? (
          <Loader2 aria-hidden className={cn("size-3.5 shrink-0 text-status-working", SPIN)} />
        ) : activity.status === "interrupted" ? (
          <CircleStop aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        ) : activity.status === "error" ? (
          <X aria-hidden className="size-3.5 shrink-0 text-status-error" />
        ) : (
          <Check aria-hidden className="size-3.5 shrink-0 text-status-connected" />
        )}
        <span className="shrink-0 tabular-nums">
          {activity.approx && !running && elapsed ? headline.replace(" for ", " for ~") : headline}
        </span>
        {chips.length > 0 && (
          <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
            {chips.map((chip, index) => (
              <span key={index} className="flex shrink-0 items-center gap-1.5">
                <span aria-hidden className="text-text-tertiary/60">
                  ·
                </span>
                {chip}
              </span>
            ))}
          </span>
        )}
        {chips.length === 0 && <span className="flex-1" />}
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
      </button>

      {open && (
        <ul
          id={bodyId}
          aria-label="Turn steps"
          className="mt-0.5 ml-[13px] flex min-w-0 flex-col gap-0.5 border-l border-border pl-2"
        >
          {activity.entries.map((entry, index) => {
            if (entry.type === "tool") return <ToolStepRow key={entry.id} step={entry} live={running} />;
            if (entry.type === "thought") {
              return (
                <ThoughtRow
                  key={entry.id}
                  thought={entry}
                  streaming={running && index === activity.entries.length - 1}
                />
              );
            }
            return <NoteRow key={entry.id} note={entry} />;
          })}
          {showHint && (
            <li className="flex min-h-7 items-center gap-2 px-1.5 py-1 text-[13px] text-text-tertiary">
              <Loader2 aria-hidden className={cn("size-3.5 shrink-0 text-status-working", SPIN)} />
              {activity.hint ?? "Thinking"}…
            </li>
          )}
          {activity.entries.length === 0 && !running && (
            <li className="px-1.5 py-1 text-[13px] text-text-tertiary">No steps recorded.</li>
          )}
        </ul>
      )}
      {clarifySteps.map((step) => (
        <ClarifyRecap
          key={step.id}
          items={step.clarify ?? []}
          pending={running && step.status === "running"}
          className="mt-1.5"
        />
      ))}
    </div>
  );
}

function countEdits(activity: TurnActivity): number {
  return activity.entries.filter(
    (entry) => entry.type === "tool" && (entry.kind === "edit" || entry.kind === "create" || entry.kind === "write")
  ).length;
}
