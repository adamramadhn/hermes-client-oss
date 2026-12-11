"use client";

import { useEffect, useRef } from "react";

import { RESUME_MIN_INTERVAL_MS, shouldRefetch } from "@/lib/pwa/freshness";
import { documentVisible, setBusy, subscribeResume, type ResumeInfo } from "@/lib/pwa/resume";

/**
 * Run `callback` when the app resumes (visible / focus / bfcache / online),
 * throttled per hook instance. The latest callback is always used.
 */
export function useOnResume(
  callback: (info: ResumeInfo) => void,
  minIntervalMs: number = RESUME_MIN_INTERVAL_MS
): void {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    let lastAt: number | null = null;
    return subscribeResume((info) => {
      const now = Date.now();
      if (!shouldRefetch({ now, lastAt, visible: documentVisible(), minIntervalMs })) return;
      lastAt = now;
      callbackRef.current(info);
    });
  }, [minIntervalMs]);
}

/**
 * Interval that only ticks while the document is visible. Hidden → stopped;
 * becoming visible restarts the clock (the resume hook covers the catch-up
 * fetch, so no immediate tick here). `enabled=false` disables it.
 */
export function useVisibleInterval(callback: () => void, ms: number, enabled = true): void {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (document.visibilityState === "visible") callbackRef.current();
      }, ms);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const sync = () => (document.visibilityState === "visible" ? start() : stop());
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [ms, enabled]);
}

/** Mark the app busy (no auto-reload) while `on` holds. */
export function useBusy(key: string, on: boolean): void {
  useEffect(() => {
    setBusy(key, on);
    return () => setBusy(key, false);
  }, [key, on]);
}
