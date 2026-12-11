"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Bot,
  ChevronRight,
  FileCode,
  FilePen,
  FilePlus,
  FileText,
  LoaderCircle,
  Terminal,
  Wrench,
} from "lucide-react";

import { inspectorData, type Subagent } from "@/lib/mock";
import { useInspectorFeed } from "@/lib/inspector/store";
import {
  EMPTY_FEED,
  type ActivityKind,
  type ActivityRow,
  type ArtifactRow,
  type InspectorFeed,
  type SubagentRow,
} from "@/lib/inspector/types";
import { useGatewaySessions } from "@/hooks/use-gateway-sessions";
import { useLayoutState } from "@/components/shell/layout-state";
import { SubagentCard } from "@/components/chat/subagent-card";
import { ArtifactViewerSheet } from "@/components/shell/artifact-viewer-sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { T3ThreadCards } from "@/components/shell/t3-thread-cards";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";

import { INSPECTOR_TABS, type InspectorTab } from "@/components/shell/inspector-tabs";

export { INSPECTOR_TABS, type InspectorTab };

const TAB_ICON: Record<InspectorTab, React.ReactNode> = {
  Subagents: <Bot className="size-4" aria-hidden />,
  Activity: <Terminal className="size-4" aria-hidden />,
  Artifacts: <FileCode className="size-4" aria-hidden />,
};

const TAB_EMPTY_COPY: Record<InspectorTab, string> = {
  Subagents: "No subagents ran in this session",
  Activity: "No activity yet",
  Artifacts: "No files touched",
};

const ACTIVITY_ICON: Record<ActivityKind, React.ReactNode> = {
  terminal: <Terminal className="size-3.5 shrink-0 text-status-connected" aria-hidden />,
  "file-edit": <FilePen className="size-3.5 shrink-0 text-text-secondary" aria-hidden />,
  "file-new": <FilePlus className="size-3.5 shrink-0 text-text-secondary" aria-hidden />,
  bot: <Bot className="size-3.5 shrink-0 text-status-working" aria-hidden />,
  tool: <Wrench className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />,
};

function clock(ms?: number): string {
  if (ms === undefined) return "--:--:--";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** SubagentRow → the card's display shape ("2m 4s · model x · tools: a, b"). */
function toCard(row: SubagentRow): Subagent {
  const elapsed =
    row.startedAt !== undefined
      ? formatDuration((row.endedAt ?? (row.status === "working" ? Date.now() : row.startedAt)) - row.startedAt)
      : "";
  const lineage =
    row.lineage ??
    [
      row.status === "working" ? (elapsed ? `running ${elapsed}` : "running") : elapsed,
      row.model ? `model ${row.model}` : "",
      row.tools.length ? `tools: ${row.tools.slice(0, 6).join(", ")}${row.tools.length > 6 ? "…" : ""}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return { id: row.id, name: row.name, status: row.status, lineage: lineage || "subagent", stream: row.stream };
}

function artifactIcon(artifact: ArtifactRow) {
  return artifact.name.endsWith(".md") ? (
    <FileText className="size-4 shrink-0 text-text-secondary" aria-hidden />
  ) : (
    <FileCode className="size-4 shrink-0 text-text-secondary" aria-hidden />
  );
}

const CHANGE_STYLE: Record<ArtifactRow["change"], string> = {
  M: "text-status-approval",
  A: "text-status-connected",
  D: "text-status-error",
};

const CHANGE_LABEL: Record<ArtifactRow["change"], string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
};

function EmptyHint({ children }: { children: React.ReactNode }) {
  return (
    <p className="w-full max-w-[280px] rounded-[10px] border border-dashed border-border px-3 py-4 text-center text-[13px] text-text-secondary">
      {children}
    </p>
  );
}

/** Non-empty tab bodies (empty tabs render a centered EmptyHint instead). */
function tabContent(
  data: InspectorFeed,
  tab: InspectorTab,
  onOpenArtifact: (artifact: ArtifactRow) => void
) {
  switch (tab) {
    case "Subagents":
      return (
        <div className="flex flex-col gap-2.5">
          {data.subagents
            .slice()
            .reverse()
            .map((row) => (
              <SubagentCard key={row.id} subagent={toCard(row)} defaultExpanded={row.status === "working"} />
            ))}
        </div>
      );
    case "Activity":
      return (
        <ol className="flex flex-col gap-2.5">
          {data.activity
            .slice()
            .reverse()
            .map((entry) => (
              <ActivityLine key={entry.id} entry={entry} />
            ))}
        </ol>
      );
    case "Artifacts":
      return (
        // Tap a row → artifact viewer sheet; everything stays inside the
        // shared 16px gutter.
        <ul className="flex flex-col divide-y divide-border/60">
          {data.artifacts.map((artifact) => (
            <li key={artifact.path}>
              <button
                type="button"
                onClick={() => onOpenArtifact(artifact)}
                title={artifact.path}
                className="flex min-h-11 w-full items-center gap-2.5 py-1.5 text-left transition-colors hover:bg-surface-2/40"
              >
                {artifactIcon(artifact)}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-mono text-xs text-text-primary">{artifact.name}</span>
                  <span className="truncate text-[11px] text-text-tertiary">{artifact.dir}</span>
                </div>
                <span
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-surface-2 font-mono text-[11px] font-semibold",
                    CHANGE_STYLE[artifact.change]
                  )}
                  aria-label={CHANGE_LABEL[artifact.change]}
                  title={CHANGE_LABEL[artifact.change]}
                >
                  {artifact.change}
                </span>
                <ChevronRight className="size-4 shrink-0 text-text-tertiary" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      );
  }
}

function ActivityLine({ entry }: { entry: ActivityRow }) {
  const duration = formatDuration(entry.durationMs);
  return (
    <li className="flex items-center gap-2.5" title={`${entry.tool} · ${entry.label}`}>
      <span className="font-mono text-[11px] whitespace-nowrap text-text-tertiary tabular-nums">
        {entry.timeLabel ?? clock(entry.startedAt)}
      </span>
      {ACTIVITY_ICON[entry.kind]}
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[13px]",
          entry.kind === "terminal" ? "font-mono text-xs text-text-secondary" : "text-text-secondary",
          entry.status === "error" && "text-status-error"
        )}
      >
        {entry.label}
      </span>
      {entry.status === "running" ? (
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-working" aria-label="Running" />
      ) : (
        <span
          className={cn(
            "shrink-0 font-mono text-[11px] tabular-nums",
            entry.status === "error" ? "text-status-error" : "text-text-tertiary"
          )}
          aria-label={entry.status === "error" ? `Failed${duration ? ` after ${duration}` : ""}` : duration}
        >
          {entry.status === "error" ? "✕ " : ""}
          {duration ? `${entry.approx ? "~" : ""}${duration}` : ""}
        </span>
      )}
    </li>
  );
}

/** Offline demo sessions keep their canned mock inspector. */
function mockFeed(sessionId: string): InspectorFeed | null {
  const mock = inspectorData[sessionId];
  if (!mock) return null;
  return {
    seen: [],
    activity: mock.activity.map((entry, index) => ({
      id: `mock-${index}`,
      tool: entry.kind,
      kind: entry.kind,
      label: entry.label,
      status: "ok",
      timeLabel: entry.time,
    })),
    artifacts: mock.artifacts.map((artifact) => ({
      path: `${artifact.dir}/${artifact.name}`,
      name: artifact.name,
      dir: artifact.dir,
      change: artifact.change,
    })),
    subagents: mock.subagents.map((subagent) => ({
      id: subagent.id,
      name: subagent.name,
      status: subagent.status,
      tools: [],
      stream: subagent.stream,
      lineage: subagent.lineage,
    })),
  };
}

/** Real gateway feed for the session; mock data only for demo sessions. */
function useSessionFeed(sessionId: string | null): InspectorFeed {
  const live = useInspectorFeed(sessionId);
  if (!sessionId) return EMPTY_FEED;
  if (live !== EMPTY_FEED) return live;
  return mockFeed(sessionId) ?? EMPTY_FEED;
}

function countsFor(data: InspectorFeed): Record<InspectorTab, number> {
  return {
    Subagents: data.subagents.length,
    Activity: data.activity.length,
    Artifacts: data.artifacts.length,
  };
}

/** Tab strip: active tab = orange text + 2px orange underline. */
function TabStrip({
  tab,
  onTab,
  counts,
  disabled = false,
}: {
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  counts: Record<InspectorTab, number>;
  disabled?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label="Inspector"
      className="scrollbar-none flex h-14 shrink-0 items-stretch gap-5 overflow-x-auto overflow-y-hidden border-b border-border px-4"
    >
      {INSPECTOR_TABS.map((name) => {
        const active = !disabled && tab === name;
        return (
          <button
            key={name}
            type="button"
            onClick={() => !disabled && onTab(name)}
            disabled={disabled}
            role="tab"
            aria-selected={active}
            aria-label={`${name} (${counts[name]})`}
            className={cn(
              "relative flex shrink-0 items-center gap-1.5 text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:text-text-primary",
              disabled
                ? "cursor-default text-text-secondary/70"
                : active
                  ? "text-accent-link"
                  : "text-text-secondary hover:text-text-primary"
            )}
          >
            {name}
            <span
              className={cn(
                "flex h-4 min-w-4 items-center justify-center rounded-full border border-border-strong bg-surface-3 px-1 text-[10px] font-semibold",
                active ? "text-text-primary" : "text-text-secondary"
              )}
            >
              {counts[name]}
            </span>
            {active && (
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-[2px] rounded-t-full bg-primary" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Tabs + body, shared by the docked inspector (desktop) and the mobile sheet.
 */
export function InspectorContent({ sessionId }: { sessionId: string | null }) {
  const { inspectorTab: tab, setInspectorTab: setTab } = useLayoutState();
  const data = useSessionFeed(sessionId);
  const counts = countsFor(data);
  const [viewerArtifact, setViewerArtifact] = useState<ArtifactRow | null>(null);

  return (
    <>
      <TabStrip tab={tab} onTab={setTab} counts={counts} />
      {counts[tab] === 0 ? (
        // Cards render above the hint (a linked T3 thread with no gateway
        // activity yet is a real state); with none, the hint centers as before.
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          {tab === "Activity" && <T3ThreadCards sessionId={sessionId} />}
          <div className="grid flex-1 place-items-center py-6">
            <EmptyHint>{TAB_EMPTY_COPY[tab]}</EmptyHint>
          </div>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-5 p-4">
            {tab === "Activity" && <T3ThreadCards sessionId={sessionId} />}
            {tabContent(data, tab, setViewerArtifact)}
          </div>
        </ScrollArea>
      )}
      <ArtifactViewerSheet
        artifact={viewerArtifact}
        open={viewerArtifact !== null}
        onClose={() => setViewerArtifact(null)}
      />
    </>
  );
}

/**
 * Desktop (>=lg) docked inspector column, 340px. In "auto" mode it collapses
 * to a slim 40px icon rail when subagents + activity + artifacts are ALL zero.
 * An explicit choice overrides that: a rail icon opens its own tab, ◫ / `]`
 * flip the rendered state, and empty tabs show their empty-state copy.
 */
export function Inspector() {
  const pathname = usePathname();
  const match = pathname.match(/^\/s\/([^/]+)$/);
  const sessionId = match ? match[1] : null;
  // Real + mock sessions (the hook falls back to mocks when offline).
  const { source } = useGatewaySessions();
  const {
    rightCollapsed: collapsed,
    openInspector,
    setInspectorEmpty,
    inspectorTab,
    setInspectorTab,
  } = useLayoutState();
  const data = useSessionFeed(sessionId);
  const counts = countsFor(data);
  const hasContent = counts.Subagents + counts.Activity + counts.Artifacts > 0;
  // Feeds the "auto" mode only; an explicit open/close always wins.
  useEffect(() => {
    setInspectorEmpty(!hasContent);
  }, [hasContent, setInspectorEmpty]);

  // Opening a session (or its first content arriving) lands on a tab that
  // has something to show, instead of e.g. "Subagents (0)" while Activity
  // has rows. Later tab switches by the user are left alone.
  const firstFilled = INSPECTOR_TABS.find((name) => counts[name] > 0);
  useEffect(() => {
    if (firstFilled && counts[inspectorTab] === 0) setInspectorTab(firstFilled);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run per session / on first content only
  }, [sessionId, firstFilled]);

  // No session selected (e.g. "/"): nothing to inspect, so no column at all.
  if (!sessionId) return null;

  // While the sessions list is still loading we can't know the session yet —
  // render the collapsed rail so the layout never flashes the wrong state.
  if (source === "loading") {
    return (
      <aside
        aria-hidden
        className="hidden h-dvh w-10 shrink-0 flex-col items-center gap-2 border-l border-border bg-surface-1 pt-3 lg:flex"
      >
        {INSPECTOR_TABS.map((name) => (
          <span key={name} className="flex size-8 items-center justify-center rounded-lg text-text-tertiary/50">
            {TAB_ICON[name]}
          </span>
        ))}
      </aside>
    );
  }

  if (collapsed) {
    return (
      <aside
        aria-label="Inspector (collapsed)"
        className="hidden h-dvh w-10 shrink-0 flex-col items-center gap-2 border-l border-border bg-surface-1 pt-3 lg:flex"
      >
        {INSPECTOR_TABS.map((name) => (
          <Tooltip key={name}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => openInspector(name)}
                aria-label={`Show ${name.toLowerCase()} (${counts[name]})`}
                className="relative flex size-8 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-surface-2 hover:text-text-primary focus-visible:bg-surface-2"
              >
                {TAB_ICON[name]}
                {counts[name] > 0 && (
                  <span
                    aria-hidden
                    className="absolute -top-1 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full border border-surface-1 bg-surface-3 px-1 text-[10px] leading-none font-semibold text-text-primary tabular-nums"
                  >
                    {counts[name]}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">{name}</TooltipContent>
          </Tooltip>
        ))}
      </aside>
    );
  }

  return (
    <aside
      aria-label="Inspector"
      className="hidden h-dvh w-[340px] shrink-0 flex-col border-l border-border bg-surface-1 lg:flex"
    >
      <InspectorContent sessionId={sessionId} />
    </aside>
  );
}
