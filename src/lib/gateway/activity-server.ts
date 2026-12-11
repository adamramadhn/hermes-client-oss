/**
 * SERVER-ONLY live session activity: the same reducer the beranda uses
 * (lib/gateway/activity-reducer.ts), fed by the manager socket's events
 * instead of the browser SSE stream. Cold start = no evidence = idle, and a
 * dropped gateway socket clears "running" — identical semantics to the
 * browser store. Used by the widget summary (`running`).
 */
import { getGatewayManager } from "@/lib/gateway/manager";
import { IDLE_ACTIVITY, reduceActivity, statusOf, type SessionActivity } from "@/lib/gateway/activity-reducer";
import { notifyWidgetSubscribers } from "@/lib/widget/events-bus";

/**
 * Events that change what the widget shows even when the running/approval
 * flags stay the same: a prompt appearing/settling (attention list), a turn
 * ending (latest / last_active_at). Streaming frames (deltas, tool progress)
 * only matter when they flip the activity state.
 */
const WIDGET_EVENTS = new Set([
  "approval.request",
  "approval.settled",
  "clarify.request",
  "clarify.settled",
  "message.start",
  "message.complete",
]);

const store = globalThis as typeof globalThis & {
  __hermesServerActivity?: Map<string, SessionActivity>;
  __hermesServerActivityStarted?: boolean;
};

function activityMap(): Map<string, SessionActivity> {
  store.__hermesServerActivity ??= new Map();
  return store.__hermesServerActivity;
}

/** Subscribe once to the manager's events (does not open the socket itself). */
export function startActivityTracker(): void {
  if (store.__hermesServerActivityStarted) return;
  store.__hermesServerActivityStarted = true;
  const manager = getGatewayManager();
  const map = activityMap();
  // Prompts already announced: a re-attach (session.resume, also done by the
  // widget collect itself) may replay `*.request` — must not loop pushes.
  const seenPrompts = new Set<string>();
  const promptKey = (sessionId: string, payload: unknown) => {
    const id = (payload as { prompt_id?: unknown } | null)?.prompt_id;
    return `${sessionId}:${typeof id === "string" ? id : ""}`;
  };
  manager.subscribeToEvents((event) => {
    const sessionId = event.session_id;
    if (!sessionId) return;
    const prev = map.get(sessionId) ?? IDLE_ACTIVITY;
    const next = reduceActivity(prev, event);
    if (!next.running && !next.approvalPending) map.delete(sessionId);
    else map.set(sessionId, next);
    // Widget SSE push (coalesced by the hub; recomputed at send time).
    let relevant = WIDGET_EVENTS.has(event.type);
    if (event.type === "approval.request" || event.type === "clarify.request") {
      const key = promptKey(sessionId, event.payload);
      relevant = !seenPrompts.has(key);
      if (seenPrompts.size > 500) seenPrompts.clear();
      seenPrompts.add(key);
    } else if (event.type === "approval.settled" || event.type === "clarify.settled") {
      seenPrompts.delete(promptKey(sessionId, event.payload));
    }
    if (relevant || statusOf(prev) !== statusOf(next)) notifyWidgetSubscribers();
  });
  manager.subscribeToState((connected) => {
    // Socket up (fresh data reachable) or down ("running" cleared): either way re-push.
    notifyWidgetSubscribers();
    if (connected) return;
    for (const [sessionId, value] of map) {
      if (!value.running) continue;
      if (value.approvalPending) map.set(sessionId, { ...value, running: false });
      else map.delete(sessionId);
    }
  });
}

export function serverDeriveStatus(sessionId: string): "working" | "approval" | "idle" {
  return statusOf(activityMap().get(sessionId));
}

/** Sessions with any live evidence (running or approval). */
export function trackedSessionIds(): string[] {
  return [...activityMap().keys()];
}
