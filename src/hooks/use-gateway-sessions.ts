"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { isSesiHabisReason } from "@/lib/auth/sesi-akses";
import { fetchProxySessions, SESSIONS_CHANGED_EVENT, type GwClientResult } from "@/lib/gateway/client";
import { deriveStatus, getActivityVersion, subscribeActivity } from "@/lib/gateway/activity";
import { mapSessionsResponse } from "@/lib/gateway/shared";
import { mockSessions } from "@/lib/gateway/mock-bridge";
import type { PwaSession } from "@/lib/gateway/types";
import { useGatewayStatus } from "@/components/shell/gateway-status";
import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";
import { useServerStatus } from "@/hooks/use-server-status";
import { mergeStatus, serverStatusOf } from "@/lib/gateway/server-status";
import { SESSIONS_POLL_MS } from "@/lib/pwa/freshness";
import type { GatewaySessionRow } from "@/lib/gateway/types";

/** A fetch frozen with the page (dead socket after resume) must not hang forever. */
const FETCH_TIMEOUT_MS = 15_000;

type SessionsResult = GwClientResult<{ sessions: GatewaySessionRow[] }>;

/**
 * Rail, mobile list and inspector each mount this hook; concurrent loads
 * (resume fires on all three at once) share ONE request. The request is
 * aborted on timeout, or when every waiter has unmounted.
 */
let shared: { promise: Promise<SessionsResult>; controller: AbortController; waiters: number } | null = null;

function acquireSessionsLoad(): { promise: Promise<SessionsResult>; release: () => void } {
  if (!shared) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const entry = {
      controller,
      waiters: 0,
      promise: fetchProxySessions(controller.signal).finally(() => {
        clearTimeout(timer);
        if (shared === entry) shared = null;
      }),
    };
    shared = entry;
  }
  const entry = shared;
  entry.waiters += 1;
  let released = false;
  return {
    promise: entry.promise,
    release: () => {
      if (released) return;
      released = true;
      entry.waiters -= 1;
      if (entry.waiters <= 0 && shared === entry) {
        shared = null;
        entry.controller.abort();
      }
    },
  };
}

export type SessionsSource = "loading" | "live" | "mock";

export interface UseGatewaySessions {
  sessions: PwaSession[];
  source: SessionsSource;
  /** True when the gateway answered but returned zero sessions. */
  empty: boolean;
  refresh: () => void;
}

/**
 * Real gateway sessions for rail + mobile root, with automatic fallback to
 * the M1 mock data when the gateway is unreachable or unauthenticated.
 */
export function useGatewaySessions(): UseGatewaySessions {
  const { connected, showToast } = useGatewayStatus();
  const [rows, setRows] = useState<PwaSession[]>(mockSessions);
  const [source, setSource] = useState<SessionsSource>("loading");
  const [empty, setEmpty] = useState(false);
  const [tick, setTick] = useState(0);
  const everLive = useRef(false);
  const wasMock = useRef(false);

  // Status never comes from the REST row: live frames (this page's event
  // stream) merged with the server view (approvals / clarifies parked on the
  // gateway + server-tracked running — cold-load truth, /api/gw/widget).
  // Mock rows keep their scripted statuses (nothing live to observe).
  const activityVersion = useSyncExternalStore(
    subscribeActivity,
    getActivityVersion,
    getActivityVersion
  );
  const server = useServerStatus();
  const sessions = useMemo(
    () =>
      rows.map((row) =>
        source === "live"
          ? { ...row, status: mergeStatus(deriveStatus(row.id), serverStatusOf(server, row.id)) }
          : row
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version bump carries the change
    [rows, source, activityVersion, server]
  );

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    const { promise, release } = acquireSessionsLoad();
    const load = async () => {
      const result = await promise;
      release();
      if (!alive) return;
      if (result.ok) {
        const mapped = mapSessionsResponse(result.data);
        everLive.current = true;
        setRows(mapped);
        setSource("live");
        setEmpty(mapped.length === 0);
        if (wasMock.current) {
          showToast("Live sessions loaded");
          wasMock.current = false;
        }
        return;
      }
      const nasib = nasibGagalMuat(result.reason, everLive.current);
      // Sesi Access habis: overlay "sesi login habis" sudah tampil; jangan berpura-pura
      // gateway mati (toast/banner "Gateway unreachable" + sesi demo).
      if (nasib === "sesi-habis") return;
      if (nasib === "pertahankan") {
        // Gateway dropped after having been live — offline mode banner
        // semantics; keep the last real list but mark the source.
        setSource("mock");
        wasMock.current = true;
        return;
      }
      setRows(mockSessions);
      setSource("mock");
      setEmpty(false);
      if (!wasMock.current) {
        wasMock.current = true;
        showToast("Gateway unreachable — showing demo sessions");
      }
    };
    void load();
    return () => {
      alive = false;
      release();
    };
  }, [tick, connected, showToast]);

  // Rename/delete anywhere on the page → refetch every list.
  useEffect(() => {
    window.addEventListener(SESSIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(SESSIONS_CHANGED_EVENT, refresh);
  }, [refresh]);

  // App resumed from memory (PWA reopened from recents, bfcache, back
  // online): the list is as old as the process — refetch now (throttled).
  useOnResume(refresh);

  // Poll while visible so the list keeps up with other devices. Runs in
  // every source state: a single failed fetch (flaky network right after
  // resume) used to flip source to "mock" and stop polling for good.
  useVisibleInterval(refresh, SESSIONS_POLL_MS);

  return { sessions, source, empty, refresh };
}

/**
 * Apa yang dilakukan daftar sesi saat memuat gagal: sesi Access habis → jangan ubah apa pun
 * (overlay yang bicara); sudah pernah live → pertahankan daftar terakhir; selain itu → sesi demo.
 */
export function nasibGagalMuat(reason: string, everLive: boolean): "sesi-habis" | "pertahankan" | "demo" {
  if (isSesiHabisReason(reason)) return "sesi-habis";
  return everLive ? "pertahankan" : "demo";
}
