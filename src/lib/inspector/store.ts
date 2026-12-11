"use client";

import { useSyncExternalStore } from "react";

import { applyGatewayEvent } from "@/lib/inspector/derive";
import { EMPTY_FEED, type InspectorFeed } from "@/lib/inspector/types";
import type { GatewayEvent } from "@/lib/gateway/types";

/**
 * Per-session Inspector feed, shared between the chat view (which owns the
 * SSE stream and seeds history) and the inspector surfaces (docked column in
 * the shell layout + mobile sheet), which live in different subtrees.
 */
const feeds = new Map<string, InspectorFeed>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Replace a session's feed with server-derived history (page load). */
export function seedInspector(sessionId: string, feed: InspectorFeed) {
  feeds.set(sessionId, feed);
  emit();
}

/** Fold one live gateway event into the session's feed. */
export function applyInspectorEvent(sessionId: string, event: GatewayEvent, now = Date.now()) {
  const prev = feeds.get(sessionId) ?? EMPTY_FEED;
  const next = applyGatewayEvent(prev, event, now);
  if (next !== prev) {
    feeds.set(sessionId, next);
    emit();
  }
}

/**
 * History rows that never got a result (a tool call still in flight when the
 * page loaded) are left by the transcript derivation as ok/approx/no-end. A
 * live turn frame proves the session is mid-flight: promote exactly those
 * rows to "running" so the Activity tab shows live work after a reload. The
 * next tool.complete / message.complete settles them again.
 */
export function promoteUnsettledToRunning(sessionId: string, now = Date.now()) {
  const prev = feeds.get(sessionId);
  if (!prev) return;
  let changed = false;
  const activity = prev.activity.map((row) => {
    if (row.status === "ok" && row.approx && row.endedAt === undefined) {
      changed = true;
      return { ...row, status: "running" as const, startedAt: row.startedAt ?? now };
    }
    return row;
  });
  if (changed) {
    feeds.set(sessionId, { ...prev, activity });
    emit();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInspectorFeed(sessionId: string | null): InspectorFeed {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId ? (feeds.get(sessionId) ?? EMPTY_FEED) : EMPTY_FEED),
    () => EMPTY_FEED
  );
}
