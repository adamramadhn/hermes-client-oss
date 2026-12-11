"use client";

import { useEffect, useSyncExternalStore } from "react";

import { SESSIONS_CHANGED_EVENT } from "@/lib/gateway/client";
import {
  SERVER_STATUS_POLL_MS,
  getServerStatus,
  refreshServerStatus,
  subscribeServerStatus,
} from "@/lib/gateway/server-status-store";
import { EMPTY_SERVER_STATUS, type ServerStatusState } from "@/lib/gateway/server-status";
import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";

/**
 * Server view of approvals / clarifies parked on the gateway + running
 * sessions (cold-load truth for badges and "Perlu perhatian"). Refreshes on
 * mount, on resume, on session-list changes and every 30 s while visible —
 * the shared store collapses concurrent callers into one request.
 */
export function useServerStatus(enabled = true): ServerStatusState {
  // State objects are immutable: the reference itself is the snapshot.
  const state = useSyncExternalStore(subscribeServerStatus, getServerStatus, getServerSnapshot);

  useEffect(() => {
    if (!enabled) return;
    void refreshServerStatus();
    const onChanged = () => void refreshServerStatus();
    window.addEventListener(SESSIONS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SESSIONS_CHANGED_EVENT, onChanged);
  }, [enabled]);

  useOnResume(() => {
    if (enabled) void refreshServerStatus();
  });
  useVisibleInterval(() => void refreshServerStatus(), SERVER_STATUS_POLL_MS, enabled);

  return state;
}

function getServerSnapshot(): ServerStatusState {
  return EMPTY_SERVER_STATUS;
}
