/**
 * Widget summary (GET /api/widget/summary) — pure normalisation from mapped
 * session rows + live status + per-session pending prompts into the LOCKED
 * contract shared with the Android companion. Titles, statuses and times
 * only: never a message body, preview or snippet.
 */
import { UNTITLED_TITLE } from "@/lib/gateway/shared";
import type { ApprovalRequestPayload, ClarifyRequestPayload, PwaSession } from "@/lib/gateway/types";

export const WIDGET_LIST_MAX = 5;
/** Calendar used for "today" (server runs in UTC; the user lives in WIB). */
export const DEFAULT_WIDGET_TZ = "Asia/Jakarta";

export interface WidgetAttentionItem {
  session_id: string;
  title: string;
  kind: "approval" | "clarify";
  /** Approval prompt id; null for clarify (read-only from the widget). */
  request_id: string | null;
  command: string | null;
  description: string | null;
}

export interface WidgetSummary {
  ok: true;
  generated_at: string;
  attention: WidgetAttentionItem[];
  running: { session_id: string; title: string }[];
  latest: { session_id: string; title: string; at: string }[];
  stats: { sessions_today: number; last_active_at: string | null };
}

/** Same-origin page variant: approvals also carry the generation the control route needs. */
export interface WidgetAttentionItemInternal extends WidgetAttentionItem {
  execution_generation: number | null;
  /** Gateway prompt id for both kinds (the app matches *.settled frames on it). */
  prompt_id?: string;
}
export interface WidgetSummaryInternal extends Omit<WidgetSummary, "attention"> {
  attention: WidgetAttentionItemInternal[];
}

export interface SessionPrompts {
  approvals: (ApprovalRequestPayload & { request_id?: unknown })[];
  clarifies: ClarifyRequestPayload[];
}

export interface SummaryInput {
  /** Mapped rows (archived / internal children already filtered). */
  sessions: readonly PwaSession[];
  /** Live derived status (same reducer as the beranda). */
  statusOf: (sessionId: string) => "working" | "approval" | "idle";
  /** Pending prompts per session (only probed sessions are present). */
  prompts: ReadonlyMap<string, SessionPrompts>;
  now: number;
  timeZone?: string;
}

export function widgetTitle(title: string | undefined): string {
  const t = (title ?? "").trim();
  return !t || t === UNTITLED_TITLE ? "Sesi tanpa judul" : t;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** YYYY-MM-DD of `ms` in `timeZone`. */
export function calendarDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(ms)
  );
}

/** Most recent first; rows without a timestamp sink (stable otherwise). */
function byRecent<T extends { lastActiveAt?: number }>(rows: readonly T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (b.row.lastActiveAt ?? -1) - (a.row.lastActiveAt ?? -1) || a.index - b.index)
    .map(({ row }) => row);
}

export function buildWidgetSummary(input: SummaryInput): WidgetSummaryInternal {
  const timeZone = input.timeZone ?? DEFAULT_WIDGET_TZ;
  const recent = byRecent(input.sessions);

  const attention: WidgetAttentionItemInternal[] = [];
  for (const session of recent) {
    const found = input.prompts.get(session.id);
    if (!found) continue;
    const title = widgetTitle(session.title);
    for (const a of found.approvals) {
      attention.push({
        session_id: session.id,
        title,
        kind: "approval",
        request_id: typeof a.request_id === "string" && a.request_id ? a.request_id : a.prompt_id,
        command: str(a.command),
        description: str(a.description),
        execution_generation: typeof a.execution_generation === "number" ? a.execution_generation : null,
        prompt_id: a.prompt_id,
      });
    }
    for (const c of found.clarifies) {
      attention.push({
        session_id: session.id,
        title,
        kind: "clarify",
        request_id: null,
        command: null,
        description: str(c.question),
        execution_generation: null,
        prompt_id: c.prompt_id,
      });
    }
  }

  const running = recent
    .filter((s) => input.statusOf(s.id) === "working")
    .slice(0, WIDGET_LIST_MAX)
    .map((s) => ({ session_id: s.id, title: widgetTitle(s.title) }));

  const timed = recent.filter((s): s is PwaSession & { lastActiveAt: number } => typeof s.lastActiveAt === "number");
  const latest = timed.slice(0, WIDGET_LIST_MAX).map((s) => ({
    session_id: s.id,
    title: widgetTitle(s.title),
    at: iso(s.lastActiveAt),
  }));

  const today = calendarDate(input.now, timeZone);
  const sessionsToday = timed.filter((s) => calendarDate(s.lastActiveAt, timeZone) === today).length;

  return {
    ok: true,
    generated_at: iso(input.now),
    attention: attention.slice(0, WIDGET_LIST_MAX),
    running,
    latest,
    stats: { sessions_today: sessionsToday, last_active_at: timed.length > 0 ? iso(timed[0].lastActiveAt) : null },
  };
}

/** Exact public contract (no internal fields leak to the companion). */
export function toPublicSummary(summary: WidgetSummaryInternal): WidgetSummary {
  return {
    ok: true,
    generated_at: summary.generated_at,
    attention: summary.attention.map((a) => ({
      session_id: a.session_id,
      title: a.title,
      kind: a.kind,
      request_id: a.request_id,
      command: a.command,
      description: a.description,
    })),
    running: summary.running.map((r) => ({ session_id: r.session_id, title: r.title })),
    latest: summary.latest.map((l) => ({ session_id: l.session_id, title: l.title, at: l.at })),
    stats: { sessions_today: summary.stats.sessions_today, last_active_at: summary.stats.last_active_at },
  };
}

/**
 * Sessions worth probing for pending prompts: everything with live evidence
 * plus the most recent few (an approval parked while nobody watched).
 */
export function probeCandidates(sessions: readonly PwaSession[], tracked: readonly string[], recentCount = 6): string[] {
  const known = new Set(sessions.map((s) => s.id));
  const out: string[] = [];
  for (const id of tracked) if (known.has(id) && !out.includes(id)) out.push(id);
  for (const s of byRecent(sessions).slice(0, recentCount)) if (!out.includes(s.id)) out.push(s.id);
  return out;
}
