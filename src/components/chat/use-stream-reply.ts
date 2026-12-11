"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const TICK_MS = 30;

export interface StreamState {
  phase: "idle" | "streaming" | "stopped";
  text: string;
}

/**
 * Mock token-by-token streaming. Feeds a canned source string into state;
 * the caller renders the partial text and calls `stop()` / `reset()`.
 */
export function useStreamReply(onComplete: (text: string) => void) {
  const [state, setState] = useState<StreamState>({ phase: "idle", text: "" });
  const timer = useRef<number | null>(null);
  const source = useRef("");
  const index = useRef(0);
  const completeRef = useRef(onComplete);
  completeRef.current = onComplete;

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearInterval(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const start = useCallback(
    (text: string) => {
      clearTimer();
      source.current = text;
      index.current = 0;
      setState({ phase: "streaming", text: "" });

      timer.current = window.setInterval(() => {
        const step = 1 + Math.floor(Math.random() * 3);
        index.current = Math.min(index.current + step, source.current.length);
        const next = source.current.slice(0, index.current);

        if (index.current >= source.current.length) {
          clearTimer();
          setState({ phase: "idle", text: "" });
          completeRef.current(next);
          return;
        }
        setState({ phase: "streaming", text: next });
      }, TICK_MS);
    },
    [clearTimer]
  );

  const stop = useCallback(() => {
    clearTimer();
    setState((prev) =>
      prev.phase === "streaming" ? { phase: "stopped", text: prev.text } : prev
    );
  }, [clearTimer]);

  const reset = useCallback(() => {
    clearTimer();
    setState({ phase: "idle", text: "" });
  }, [clearTimer]);

  return {
    ...state,
    isStreaming: state.phase === "streaming",
    start,
    stop,
    reset,
  };
}
