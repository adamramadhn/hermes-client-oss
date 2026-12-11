"use client";

import { useCallback, useEffect, useReducer, useState } from "react";

import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";
import {
  fetchLedgerOverview,
  fetchLedgerPushStatus,
  fetchLedgerSummary,
  LEDGER_CHANGED_EVENT,
  type LedgerResult,
} from "@/lib/ledger/client";
import { createSharedLoad } from "@/lib/ledger/shared-load";
import { initialLoad, loadReducer, type LoadState } from "@/lib/ledger/state";
import type { LedgerOverview, LedgerPushStatus, LedgerSummary } from "@/lib/ledger/types";

/** Polling 30 dtk saat terlihat + refetch saat layar kembali terlihat. */
export const LEDGER_POLL_MS = 30_000;
/** Fetch yang membeku bersama halaman (socket mati setelah resume) tidak boleh menggantung. */
const FETCH_TIMEOUT_MS = 15_000;

const acquireOverview = createSharedLoad(fetchLedgerOverview, FETCH_TIMEOUT_MS);
const acquireSummary = createSharedLoad(fetchLedgerSummary, FETCH_TIMEOUT_MS);
const acquirePushStatus = createSharedLoad(fetchLedgerPushStatus, FETCH_TIMEOUT_MS);

export interface UseLedger<T> {
  state: LoadState<T>;
  refresh: () => void;
}

function useLedgerResource<T extends { fetchedAt: string }>(
  acquire: () => { promise: Promise<LedgerResult<T>>; release: () => void },
  enabled: boolean
): UseLedger<T> {
  const [state, dispatch] = useReducer(loadReducer<T>, undefined, initialLoad<T>);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    dispatch({ type: "start" });
    const { promise, release } = acquire();
    void promise.then((result) => {
      release();
      if (!alive) return;
      if (result.ok) dispatch({ type: "success", data: result.data, at: result.data.fetchedAt, receivedAt: Date.now() });
      else dispatch({ type: "failure", error: result.error });
    });
    return () => {
      alive = false;
      release();
    };
  }, [tick, enabled, acquire]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener(LEDGER_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(LEDGER_CHANGED_EVENT, refresh);
  }, [refresh, enabled]);

  useOnResume(() => {
    if (enabled) refresh();
  });
  useVisibleInterval(refresh, LEDGER_POLL_MS, enabled);

  return { state, refresh };
}

export function useLedgerOverview(): UseLedger<LedgerOverview> {
  return useLedgerResource(acquireOverview, true);
}

export function useLedgerSummary(enabled = true): UseLedger<LedgerSummary> {
  return useLedgerResource(acquireSummary, enabled);
}

/** Status pemantau push approval (layar /ledger). */
export function useLedgerPushStatus(): UseLedger<LedgerPushStatus> {
  return useLedgerResource(acquirePushStatus, true);
}
