"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Radio } from "lucide-react";

import { fetchT3ThreadStatus, type T3ThreadStatus } from "@/lib/t3/client";
import { cn } from "cn";

/** Poll cadence while the inspector (Activity tab) is mounted. */
const POLL_MS = 20_000;
/** Local label ticker — relative times stay honest between polls (no network). */
const TICK_MS = 5_000;

const STATE_STYLE: Record<T3ThreadStatus["state"], { badge: string; dot: string; label: string }> = {
  running: {
    badge: "border-primary/40 bg-primary/15 text-accent-ink",
    dot: "bg-primary",
    label: "running",
  },
  done: {
    badge: "border-border-strong bg-surface-3 text-text-secondary",
    dot: "bg-text-tertiary",
    label: "done",
  },
  failed: {
    badge: "border-status-error/40 bg-status-error/10 text-status-error",
    dot: "bg-status-error",
    label: "failed",
  },
  unknown: {
    badge: "border-border-strong bg-surface-3 text-text-tertiary",
    dot: "bg-text-tertiary/60",
    label: "unknown",
  },
};

function ago(iso: string | null, now: number): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function elapsed(iso: string | null, now: number): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * Progress cards for the T3 threads linked to this Hermes session (the agent
 * registers links after `t3 thread start`). Polls /api/gw/t3/status every 20s
 * ONLY while mounted (inspector Activity tab open); renders nothing when no
 * thread is linked — no hollow cards. Read-only: the PWA never writes to T3.
 */
export function T3ThreadCards({ sessionId }: { sessionId: string | null }) {
  const [threads, setThreads] = useState<T3ThreadStatus[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  const aliveRef = useRef(true);

  useEffect(() => {
    if (!sessionId) return;
    aliveRef.current = true;
    const controller = new AbortController();
    let timer = 0;
    const poll = async () => {
      const result = await fetchT3ThreadStatus(sessionId, controller.signal);
      if (!aliveRef.current) return;
      if (result.ok) {
        setThreads(result.threads);
        setNow(Date.now());
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      aliveRef.current = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [sessionId]);

  useEffect(() => {
    const ticker = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(ticker);
  }, []);

  const toggle = useCallback((threadId: string) => {
    setExpanded((prev) => ({ ...prev, [threadId]: !prev[threadId] }));
  }, []);

  if (!sessionId || threads.length === 0) return null;

  return (
    <section aria-label="T3 thread progress" className="flex flex-col gap-1.5">
      <p className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">
        <Radio className="size-3" aria-hidden />
        T3 threads
      </p>
      {threads.map((thread) => {
        const style = STATE_STYLE[thread.state] ?? STATE_STYLE.unknown;
        const running = thread.state === "running";
        const isExpanded = !!expanded[thread.thread_id];
        const runElapsed = running ? elapsed(thread.run_started_at, now) : "";
        const updated = ago(thread.updated_at, now);
        const lineage = [thread.provider, thread.model].filter(Boolean).join(" · ");
        return (
          <article
            key={thread.thread_id}
            className="rounded-[10px] border border-border bg-surface-2/40 px-3 py-2.5"
          >
            <div className="flex items-start gap-2">
              <span aria-hidden className="relative mt-1.5 flex size-2 shrink-0">
                {running && (
                  <span className={cn("absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping", style.dot)} />
                )}
                <span className={cn("relative inline-flex size-2 rounded-full", style.dot)} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] leading-tight font-medium text-text-primary" title={thread.title || thread.thread_id}>
                  {thread.title || thread.thread_id}
                </p>
                <p className="truncate text-[11px] text-text-tertiary">
                  {lineage || "provider tidak diketahui"}
                </p>
              </div>
              <span
                className={cn(
                  "flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase",
                  style.badge
                )}
              >
                {running && <LoaderCircle className="size-2.5 motion-safe:animate-spin" aria-hidden />}
                {style.label}
              </span>
            </div>

            <div className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-text-tertiary tabular-nums">
              {runElapsed && <span>elapsed {runElapsed}</span>}
              {runElapsed && updated && <span aria-hidden>·</span>}
              {updated && <span>updated {updated}</span>}
            </div>

            {thread.tail && (
              <button
                type="button"
                onClick={() => toggle(thread.thread_id)}
                aria-expanded={isExpanded}
                aria-label={isExpanded ? "Ciutkan output thread" : "Perluas output thread"}
                className="mt-1.5 flex w-full items-start gap-1.5 rounded-[8px] px-1 py-1 text-left outline-none hover:bg-surface-3/40 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "mt-0.5 size-3 shrink-0 text-text-tertiary transition-transform duration-150 motion-reduce:transition-none",
                    isExpanded ? "rotate-0" : "-rotate-90"
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap text-text-secondary",
                    !isExpanded && "line-clamp-2"
                  )}
                >
                  {thread.tail}
                </span>
              </button>
            )}
          </article>
        );
      })}
    </section>
  );
}
