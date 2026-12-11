"use client";

/**
 * /widget container: loads the compact summary from /api/gw/widget (normal
 * app auth), keeps it fresh (resume + 60 s visible poll), and answers
 * approvals through the existing /api/gw/control route — same RPC + the same
 * optimistic busy/resolve helpers as the chat timeline's approval cards.
 *
 * Anti-glitch: one load in flight at a time, AbortController + 15 s timeout,
 * stale data stays on screen while a refresh or an error shows.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { WidgetView, type WidgetDecision, type WidgetLoadState } from "@/components/widget/widget-view";
import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";
import { isDestructiveCommand as isDestructive } from "@/lib/chat-utils";
import { fetchProxyWidget, postControl } from "@/lib/gateway/client";
import { markBusy, resolvePrompt } from "@/lib/gateway/prompts";
import type { WidgetAttentionItemInternal, WidgetSummaryInternal } from "@/lib/widget/summary";

const POLL_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;
/** A destructive approve stays armed this long waiting for the second tap. */
const ARM_MS = 4_000;

export function WidgetPage() {
  const focus = useSearchParams().get("focus");
  const [data, setData] = useState<WidgetSummaryInternal | null>(null);
  const [state, setState] = useState<WidgetLoadState>("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [errorReason, setErrorReason] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<WidgetDecision[]>([]);
  const inflight = useRef<AbortController | null>(null);
  const attentionRef = useRef<HTMLElement | null>(null);
  const focused = useRef(false);

  const load = useCallback(async () => {
    if (inflight.current) return; // in-flight guard
    const controller = new AbortController();
    inflight.current = controller;
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    setRefreshing(true);
    try {
      const result = await fetchProxyWidget(controller.signal);
      if (result.ok) {
        setData(result.data);
        setState("ready");
        setErrorReason(null);
        // Drop local decision state for approvals the gateway no longer lists.
        const live = new Set(result.data.attention.map((a) => a.request_id).filter(Boolean));
        setDecisions((prev) => prev.filter((d) => live.has(d.prompt_id)));
        return;
      }
      const offline = result.offline === true || (typeof navigator !== "undefined" && navigator.onLine === false);
      setState(offline ? "offline" : "error");
      setErrorReason(result.reason);
    } finally {
      clearTimeout(timer);
      if (inflight.current === controller) inflight.current = null;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => inflight.current?.abort();
  }, [load]);
  useOnResume(() => void load());
  useVisibleInterval(() => void load(), POLL_MS);

  // ?focus=approvals → bring "Perlu perhatian" into view once data is in.
  useEffect(() => {
    if (focus !== "approvals" || !data || focused.current) return;
    focused.current = true;
    attentionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focus, data]);

  const armTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = armTimers.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  const onDecide = useCallback(
    async (item: WidgetAttentionItemInternal, choice: "once" | "deny") => {
      const id = item.request_id;
      if (!id || item.execution_generation === null) return;
      const current = decisions.find((d) => d.prompt_id === id);
      if (current?.busy || current?.decision) return;

      // Destructive approve (same rule as the chat card's hold-to-confirm):
      // first tap arms, second (within ARM_MS) sends.
      const destructive = choice === "once" && !!item.command && isDestructive(item.command);
      if (destructive && !current?.armed) {
        setDecisions((prev) => upsert(prev, id, { armed: true, error: null }));
        clearTimeout(armTimers.current.get(id));
        armTimers.current.set(
          id,
          setTimeout(() => setDecisions((prev) => upsert(prev, id, { armed: false })), ARM_MS)
        );
        return;
      }

      setDecisions((prev) => markBusy(upsert(prev, id, { armed: false }), id));
      const result = await postControl("approve", {
        session_id: item.session_id,
        execution_generation: item.execution_generation,
        prompt_id: id,
        choice,
      });
      setDecisions((prev) =>
        resolvePrompt(prev, id, result.ok ? { ok: true } : { ok: false, reason: result.reason }, { decision: choice })
      );
      if (result.ok) void load();
    },
    [decisions, load]
  );

  return (
    <WidgetView
      state={state}
      data={data}
      refreshing={refreshing && data !== null}
      errorReason={errorReason}
      decisions={decisions}
      onRetry={() => void load()}
      onDecide={(item, choice) => void onDecide(item, choice)}
      attentionRef={attentionRef}
    />
  );
}

function upsert(prev: WidgetDecision[], id: string, patch: Partial<WidgetDecision>): WidgetDecision[] {
  if (!prev.some((d) => d.prompt_id === id)) {
    return [...prev, { prompt_id: id, busy: false, error: null, decision: null, ...patch }];
  }
  return prev.map((d) => (d.prompt_id === id ? { ...d, ...patch } : d));
}
