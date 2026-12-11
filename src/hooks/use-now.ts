"use client";

import { useEffect, useState } from "react";

type Target = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * Panggil `tick` begitu app kembali dipakai: tab/HP terlihat lagi (visibilitychange),
 * jendela fokus, atau halaman dipulihkan dari bfcache (pageshow). Timer di latar
 * di-throttle atau dibekukan, jadi tanpa ini jam layar tertinggal dan data basi
 * (mis. status push) sempat terbaca segar setelah HP bangun.
 */
export function subscribeClockResume(doc: Target & { visibilityState?: string }, win: Target, tick: () => void): () => void {
  const onVisible = () => {
    if (doc.visibilityState !== "hidden") tick();
  };
  doc.addEventListener("visibilitychange", onVisible);
  win.addEventListener("focus", tick);
  win.addEventListener("pageshow", tick);
  return () => {
    doc.removeEventListener("visibilitychange", onVisible);
    win.removeEventListener("focus", tick);
    win.removeEventListener("pageshow", tick);
  };
}

/** Jam layar: diperbarui tiap `ms` dan segera saat app kembali terlihat/fokus. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, ms);
    const off = typeof document !== "undefined" && typeof window !== "undefined" ? subscribeClockResume(document, window, tick) : () => {};
    return () => {
      clearInterval(timer);
      off();
    };
  }, [ms]);
  return now;
}
