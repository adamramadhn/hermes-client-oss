"use client";

/**
 * Browser store for the server-side session status (rules in
 * lib/gateway/server-status.ts). One shared snapshot for every mounted
 * surface (beranda, rail, mobile list, inspector): fetches are de-duplicated
 * (one in flight, a minimum gap between two), aborted after a timeout, and a
 * failure only keeps the last good view — it never stops later refreshes.
 */
import { subscribeActivityEvents } from "@/lib/gateway/activity";
import { fetchProxyWidget } from "@/lib/gateway/client";
import {
  EMPTY_SERVER_STATUS,
  applyServerStatusEvent,
  applySnapshot,
  type ServerStatusState,
} from "@/lib/gateway/server-status";

/** Two refreshes closer than this collapse into one (mounts + resume + poll). */
export const SERVER_STATUS_MIN_GAP_MS = 4_000;
/** Background cadence while visible (live frames cover the fast path). */
export const SERVER_STATUS_POLL_MS = 30_000;
const FETCH_TIMEOUT_MS = 15_000;

let state: ServerStatusState = EMPTY_SERVER_STATUS;
let version = 0;
const listeners = new Set<() => void>();
let inflight = false;
let lastStartAt = 0;
let offEvents: (() => void) | null = null;

function set(next: ServerStatusState) {
  if (next === state) return;
  state = next;
  version += 1;
  for (const listener of listeners) listener();
}

/** Fetch `/api/gw/widget` now (unless one is in flight / just ran). Never throws. */
export async function refreshServerStatus(): Promise<void> {
  if (typeof window === "undefined" || inflight) return;
  const now = Date.now();
  if (now - lastStartAt < SERVER_STATUS_MIN_GAP_MS) return;
  inflight = true;
  lastStartAt = now;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const result = await fetchProxyWidget(controller.signal);
    if (result.ok && Array.isArray(result.data.attention) && Array.isArray(result.data.running)) {
      set(applySnapshot(state, result.data, Date.now()));
    }
  } catch {
    // Keep the last good view; the next resume / poll tries again.
  } finally {
    clearTimeout(timer);
    inflight = false;
  }
}

export function subscribeServerStatus(listener: () => void): () => void {
  listeners.add(listener);
  if (!offEvents) {
    offEvents = subscribeActivityEvents((event) => set(applyServerStatusEvent(state, event, Date.now())));
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && offEvents) {
      offEvents();
      offEvents = null;
    }
  };
}

export function getServerStatusVersion(): number {
  return version;
}

export function getServerStatus(): ServerStatusState {
  return state;
}
