"use client";

import { useEffect, useState } from "react";

import type { MascotState } from "@/lib/mascot/engine";
import { nextTransitionIn, resolveMascotState, type MascotInputs } from "@/lib/mascot/state";

/**
 * Resolve the composer mascot state from existing chat signals. Re-evaluates
 * on input changes, plus one timeout for time-based moves (sukses → duduk,
 * duduk → tidur) — no polling.
 */
export function useMascotState(inputs: MascotInputs): MascotState {
  const { working, toolRunning, asking, outcome, lastActivityAt } = inputs;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const current = { working, toolRunning, asking, outcome, lastActivityAt };
    const wait = nextTransitionIn(current, Date.now());
    if (wait === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), wait + 20);
    return () => window.clearTimeout(timer);
  }, [working, toolRunning, asking, outcome, lastActivityAt, now]);

  // Date.now() at render keeps the result correct right after an input change.
  return resolveMascotState({ working, toolRunning, asking, outcome, lastActivityAt }, Math.max(now, Date.now()));
}
