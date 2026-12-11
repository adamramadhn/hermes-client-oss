"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";

/**
 * Wall clock for the homescreen: null during SSR + first client render
 * (server time zone ≠ the phone's → hydration mismatch), then Date.now(),
 * refreshed every minute while visible and on every resume — so a PWA
 * reopened the next morning never still says "malam".
 */
export function useHomeClock(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
  }, []);
  useVisibleInterval(() => setNow(Date.now()), 60_000);
  useOnResume(() => setNow(Date.now()), 0);
  return now;
}

const LG = "(min-width: 64rem)";
function subscribe(onChange: () => void) {
  const media = window.matchMedia(LG);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/**
 * true ≥ lg, false below, null on the server / before hydration. Lets the
 * root page mount exactly ONE hero (one animated mascot canvas) instead of
 * a CSS-hidden twin that would keep its rAF loop running.
 */
export function useIsDesktop(): boolean | null {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(LG).matches,
    () => null
  );
}
