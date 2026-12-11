/**
 * Server-side session status for the beranda / rail / list — pure.
 *
 * The browser's live activity store (lib/gateway/activity.ts) only knows what
 * it saw on the event stream since the page loaded, so a cold load (app
 * closed when an approval was raised, push tapped later) shows every session
 * idle. `/api/gw/widget` (collectWidgetSummary) reads the gateway itself:
 * parked approvals + clarifies per session and the server tracker's running
 * set. This module folds those snapshots together with live frames:
 *
 * - a snapshot replaces the server view; a live `*.request` adds a mark at
 *   once (no waiting for the next poll);
 * - a live `*.settled` / `message.complete` removes the mark everywhere and
 *   tombstones the prompt, so a slightly stale snapshot (the server reuses a
 *   collection for 5 s) cannot resurrect it;
 * - `mergeStatus` combines live and server: approval > working > idle.
 *
 * No DOM, no fetch — the client store lives in server-status-store.ts.
 */
import type { GatewayEvent } from "@/lib/gateway/types";
import type { WidgetSummaryInternal } from "@/lib/widget/summary";

export type SessionStatus = "working" | "approval" | "idle";

export interface AttentionMark {
  sessionId: string;
  /** Gateway prompt id (null only for an older server without it). */
  promptId: string | null;
  kind: "approval" | "clarify";
  /** Client clock when this mark was learned. */
  at: number;
  origin: "server" | "live";
}

export interface ServerStatusState {
  /** Client clock of the last successful snapshot (null = never). */
  fetchedAt: number | null;
  marks: AttentionMark[];
  running: string[];
  /** prompt id → when it settled live (tombstone). */
  settled: Record<string, number>;
  /** session id → when its turn ended live. */
  endedAt: Record<string, number>;
}

export const EMPTY_SERVER_STATUS: ServerStatusState = {
  fetchedAt: null,
  marks: [],
  running: [],
  settled: {},
  endedAt: {},
};

/** A settled prompt stays dead this long against stale snapshots. */
export const SETTLED_TOMBSTONE_MS = 60_000;
/**
 * A live-only mark / a live turn end beats snapshots for this long: the
 * server reuses one collection for 5 s, so a snapshot fetched right after a
 * live frame may predate it.
 */
export const LIVE_GRACE_MS = 10_000;

function markKey(m: Pick<AttentionMark, "sessionId" | "promptId" | "kind">): string {
  return m.promptId ?? `${m.sessionId}\u0000${m.kind}`;
}

function pruneTimes(record: Record<string, number>, now: number, ttl: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, at] of Object.entries(record)) if (now - at < ttl) out[key] = at;
  return out;
}

/** Fold a fresh `/api/gw/widget` summary into the state. */
export function applySnapshot(
  state: ServerStatusState,
  summary: Pick<WidgetSummaryInternal, "attention" | "running">,
  now: number
): ServerStatusState {
  const settled = pruneTimes(state.settled, now, SETTLED_TOMBSTONE_MS);
  const endedAt = pruneTimes(state.endedAt, now, LIVE_GRACE_MS);

  const marks: AttentionMark[] = [];
  const seen = new Set<string>();
  for (const item of summary.attention) {
    const promptId =
      typeof item.prompt_id === "string" && item.prompt_id
        ? item.prompt_id
        : item.kind === "approval" && item.request_id
          ? item.request_id
          : null;
    if (promptId && settled[promptId] !== undefined) continue;
    const mark: AttentionMark = { sessionId: item.session_id, promptId, kind: item.kind, at: now, origin: "server" };
    const key = markKey(mark);
    if (seen.has(key)) continue;
    seen.add(key);
    marks.push(mark);
  }
  // Live marks the snapshot may predate survive their grace window.
  for (const mark of state.marks) {
    if (mark.origin !== "live" || now - mark.at >= LIVE_GRACE_MS || seen.has(markKey(mark))) continue;
    seen.add(markKey(mark));
    marks.push(mark);
  }

  const running = summary.running.map((r) => r.session_id).filter((id) => endedAt[id] === undefined);
  return { fetchedAt: now, marks, running: [...new Set(running)], settled, endedAt };
}

/** Fold one live gateway frame in. Returns `state` itself when nothing changes. */
export function applyServerStatusEvent(state: ServerStatusState, event: GatewayEvent, now: number): ServerStatusState {
  const sessionId = event.session_id;
  if (!sessionId) return state;
  const promptId = (event.payload as { prompt_id?: unknown } | undefined)?.prompt_id;
  switch (event.type) {
    case "approval.request":
    case "clarify.request": {
      if (typeof promptId !== "string" || !promptId || state.settled[promptId] !== undefined) return state;
      if (state.marks.some((m) => m.promptId === promptId)) return state;
      const kind = event.type === "approval.request" ? "approval" : "clarify";
      return { ...state, marks: [...state.marks, { sessionId, promptId, kind, at: now, origin: "live" }] };
    }
    case "approval.settled":
    case "clarify.settled": {
      if (typeof promptId !== "string" || !promptId) return state;
      return {
        ...state,
        marks: state.marks.filter((m) => m.promptId !== promptId),
        settled: { ...state.settled, [promptId]: now },
      };
    }
    case "message.complete": {
      // A finished turn has nothing parked on the user any more.
      const gone = state.marks.filter((m) => m.sessionId === sessionId);
      if (gone.length === 0 && !state.running.includes(sessionId) && state.endedAt[sessionId] === undefined) return state;
      const settled = { ...state.settled };
      for (const m of gone) if (m.promptId) settled[m.promptId] = now;
      return {
        ...state,
        marks: state.marks.filter((m) => m.sessionId !== sessionId),
        running: state.running.filter((id) => id !== sessionId),
        settled,
        endedAt: { ...state.endedAt, [sessionId]: now },
      };
    }
    case "message.start": {
      if (state.endedAt[sessionId] === undefined) return state;
      const endedAt = { ...state.endedAt };
      delete endedAt[sessionId];
      return { ...state, endedAt };
    }
    default:
      return state;
  }
}

/** What the server view says about one session. */
export function serverStatusOf(state: ServerStatusState, sessionId: string): SessionStatus {
  if (state.marks.some((m) => m.sessionId === sessionId)) return "approval";
  return state.running.includes(sessionId) ? "working" : "idle";
}

/** Live and server evidence combined: approval > working > idle. */
export function mergeStatus(live: SessionStatus, server: SessionStatus): SessionStatus {
  if (live === "approval" || server === "approval") return "approval";
  if (live === "working" || server === "working") return "working";
  return "idle";
}
