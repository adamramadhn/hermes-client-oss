"use client";

/**
 * Live per-session activity, fed by the gateway event stream. Cold load has
 * no evidence, so every session starts idle — `is_active` on the gateway row
 * is NOT a running flag (it marks the active profile row and is true on empty
 * sessions too).
 */
import type { GatewayEvent } from "@/lib/gateway/types";
import { periksaSesiSetelahPutus } from "@/lib/auth/sesi-akses";
import { IDLE_ACTIVITY as IDLE, reduceActivity, statusOf, type SessionActivity } from "@/lib/gateway/activity-reducer";
import { LONG_HIDDEN_MS } from "@/lib/pwa/freshness";
import { subscribeResume } from "@/lib/pwa/resume";

export type { SessionActivity };

const activity = new Map<string, SessionActivity>();
const listeners = new Set<() => void>();
const eventListeners = new Set<(event: GatewayEvent) => void>();
let version = 0;
let source: EventSource | null = null;

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

function update(sessionId: string, change: (prev: SessionActivity) => SessionActivity) {
  const prev = activity.get(sessionId) ?? IDLE;
  const next = change(prev);
  if (next.running === prev.running && next.approvalPending === prev.approvalPending) return;
  if (!next.running && !next.approvalPending) activity.delete(sessionId);
  else activity.set(sessionId, next);
  emit();
}

/** Rules live in lib/gateway/activity-reducer.ts (shared with the server tracker). */
export function applyActivityEvent(event: GatewayEvent) {
  const sessionId = event.session_id;
  if (!sessionId) return;
  update(sessionId, (prev) => reduceActivity(prev, event));
}

/** The gateway connection dropped: no live evidence remains for "working". */
function clearRunning() {
  let changed = false;
  for (const [sessionId, value] of activity) {
    if (!value.running) continue;
    changed = true;
    if (value.approvalPending) activity.set(sessionId, { ...value, running: false });
    else activity.delete(sessionId);
  }
  if (changed) emit();
}

function openStream() {
  if (source || typeof window === "undefined") return;
  const stream = new EventSource("/api/gw/stream");
  source = stream;
  stream.addEventListener("state", (raw) => {
    try {
      const data = JSON.parse((raw as MessageEvent<string>).data) as { connected?: boolean };
      if (data.connected === false) clearRunning();
    } catch {
      // Malformed frame — ignore.
    }
  });
  // App server unreachable: "working" badges would otherwise stick. An expired
  // Access session also lands here (EventSource exposes no status): probe.
  stream.onerror = () => {
    clearRunning();
    periksaSesiSetelahPutus();
  };
  stream.addEventListener("gw-event", (raw) => {
    try {
      const event = (JSON.parse((raw as MessageEvent<string>).data) as { event: GatewayEvent }).event;
      applyActivityEvent(event);
      for (const listener of eventListeners) {
        try {
          listener(event);
        } catch {
          // One bad consumer must not starve the others.
        }
      }
    } catch {
      // Malformed frame — ignore.
    }
  });
}

function closeStream() {
  source?.close();
  source = null;
}

/**
 * After a long background stretch (PWA frozen in recents) the EventSource can
 * be a silent zombie: no error, no frames. Reopen it, and drop "working"
 * badges — the frames that would have cleared them were missed (cold-load
 * semantics: no live evidence → idle).
 */
let offResume: (() => void) | null = null;
function watchResume() {
  if (offResume) return;
  offResume = subscribeResume((info) => {
    if (listeners.size === 0) return;
    if (info.kind !== "online" && info.hiddenMs < LONG_HIDDEN_MS) return;
    closeStream();
    clearRunning();
    openStream();
  });
}

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  openStream();
  watchResume();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) closeStream();
  };
}

/**
 * Raw gateway frames from the shared stream (server-attention store: settle /
 * request frames keep the cold-load status honest). Rides the activity
 * subscription: the stream only runs while some activity listener exists.
 */
export function subscribeActivityEvents(listener: (event: GatewayEvent) => void): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

export function getActivityVersion(): number {
  return version;
}

export function getSessionActivity(sessionId: string): SessionActivity | undefined {
  return activity.get(sessionId);
}

/** Badge status for a session row: approval > working > idle. */
export function deriveStatus(sessionId: string): "working" | "approval" | "idle" {
  return statusOf(activity.get(sessionId));
}
