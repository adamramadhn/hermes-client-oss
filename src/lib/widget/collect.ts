/**
 * SERVER-ONLY: gather the widget summary from the gateway — REST session list
 * + live status (server activity tracker) + pending prompts via the shared
 * control plumbing (`replay` = approval.pending, `prompts` = resume snapshot
 * for parked clarifies). Concurrent callers share one in-flight collection,
 * and a fresh result is reused for a few seconds.
 */
import { serverDeriveStatus, startActivityTracker, trackedSessionIds } from "@/lib/gateway/activity-server";
import { runControl } from "@/lib/gateway/control";
import { fetchGatewaySessions } from "@/lib/gateway/http";
import { mergeParkedApprovals, parkedApprovals, parkedClarifies, replayedApprovals } from "@/lib/gateway/prompts";
import { mapSessionsResponse } from "@/lib/gateway/shared";
import {
  DEFAULT_WIDGET_TZ,
  buildWidgetSummary,
  probeCandidates,
  type SessionPrompts,
  type WidgetSummaryInternal,
} from "@/lib/widget/summary";

export type CollectResult = { ok: true; summary: WidgetSummaryInternal } | { ok: false; reason: "gateway_unavailable" };

const REUSE_MS = 5_000;

const store = globalThis as typeof globalThis & {
  __hermesWidgetSummary?: { at: number; result: CollectResult } | null;
  __hermesWidgetInflight?: Promise<CollectResult> | null;
  __hermesWidgetGeneration?: number;
};

async function collectOnce(): Promise<CollectResult> {
  startActivityTracker();
  const listed = await fetchGatewaySessions(60);
  if (!listed.ok) return { ok: false, reason: "gateway_unavailable" };
  const sessions = mapSessionsResponse(listed.data);

  const candidates = probeCandidates(sessions, trackedSessionIds());
  let anyControlOk = candidates.length === 0;
  const prompts = new Map<string, SessionPrompts>();
  await Promise.all(
    candidates.map(async (sessionId) => {
      const [approvals, snapshot] = await Promise.all([
        runControl("replay", { session_id: sessionId }),
        runControl("prompts", { session_id: sessionId }),
      ]);
      if (approvals.ok || snapshot.ok) anyControlOk = true;
      const snap = snapshot.ok
        ? ((snapshot.result ?? {}) as { prompts?: unknown; execution_generation?: unknown })
        : null;
      const generation = typeof snap?.execution_generation === "number" ? snap.execution_generation : null;
      const entry: SessionPrompts = {
        // The live `approval.pending` rows carry `request_id` and no generation;
        // the resume snapshot carries both — snapshot first, replay as fallback.
        approvals: mergeParkedApprovals(
          parkedApprovals(snap?.prompts),
          approvals.ok ? replayedApprovals(approvals.result, generation) : []
        ),
        clarifies: parkedClarifies(snap?.prompts),
      };
      if (entry.approvals.length > 0 || entry.clarifies.length > 0) prompts.set(sessionId, entry);
    })
  );
  // REST answered but the control socket is dead: "nothing needs you" would be a lie.
  if (!anyControlOk) return { ok: false, reason: "gateway_unavailable" };

  return {
    ok: true,
    summary: buildWidgetSummary({
      sessions,
      statusOf: serverDeriveStatus,
      prompts,
      now: Date.now(),
      timeZone: process.env.WIDGET_TZ?.trim() || DEFAULT_WIDGET_TZ,
    }),
  };
}

export function collectWidgetSummary(): Promise<CollectResult> {
  const cached = store.__hermesWidgetSummary;
  if (cached && cached.result.ok && Date.now() - cached.at < REUSE_MS) return Promise.resolve(cached.result);
  if (store.__hermesWidgetInflight) return store.__hermesWidgetInflight;
  // A collection started before an invalidation must not refill the cache
  // (or clear a newer in-flight one) with pre-change data.
  const generation = (store.__hermesWidgetGeneration ??= 0);
  const current = () => store.__hermesWidgetGeneration === generation;
  const task = collectOnce()
    .catch((): CollectResult => ({ ok: false, reason: "gateway_unavailable" }))
    .then((result) => {
      if (current()) store.__hermesWidgetSummary = { at: Date.now(), result };
      return result;
    })
    .finally(() => {
      if (current()) store.__hermesWidgetInflight = null;
    });
  store.__hermesWidgetInflight = task;
  return task;
}

/**
 * Something changed (an action, a gateway event): the next summary must be
 * fresh — drop the cache AND any collection already in flight.
 */
export function invalidateWidgetSummary(): void {
  store.__hermesWidgetGeneration = (store.__hermesWidgetGeneration ?? 0) + 1;
  store.__hermesWidgetSummary = null;
  store.__hermesWidgetInflight = null;
}
