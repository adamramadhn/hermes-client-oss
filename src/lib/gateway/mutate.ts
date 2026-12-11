/** SERVER-ONLY: session.mutate + error classification for /api/gw routes. */
import { getGatewayManager } from "@/lib/gateway/manager";
import { safeGatewayReason } from "@/lib/gateway/safe-reason";


/* ------------------------------------------------------------------ */
/* session.mutate (gateway/session_mutations.py)                       */
/* ------------------------------------------------------------------ */

export type MutateResult =
  | { ok: true; result: unknown }
  | { ok: false; status: number; reason: string };

/**
 * Run one `session.mutate` operation. Params are the gateway's `_FIELDS`
 * {session_id, request_id, expected_revision, operation, payload}, plus
 * `expected_generation`, which delete requires (persistence/authority/runtime.py).
 * - rename: payload {title: string}
 * - delete: payload {}  (refused while the session is running → 409)
 * `revision_conflict` / `stale_generation` refusals carry the fresh fences; retried once.
 */
export async function mutateSession(
  sessionId: string,
  operation: "rename" | "delete",
  payload: Record<string, unknown>
): Promise<MutateResult> {
  const manager = getGatewayManager();
  manager.ensureConnected();
  let revision: number | null;
  let generation: number | null;
  try {
    ({ revision, generation } = await manager.resumeForFences(sessionId));
  } catch (error) {
    return classify(error);
  }
  if (revision === null) return { ok: false, status: 502, reason: "no revision" };
  const needsGeneration = operation === "delete";
  if (needsGeneration && generation === null) return { ok: false, status: 502, reason: "no generation" };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await manager.rpc(
        "session.mutate",
        {
          session_id: sessionId,
          request_id: crypto.randomUUID(),
          expected_revision: revision,
          ...(needsGeneration ? { expected_generation: generation } : {}),
          operation,
          payload,
        },
        20_000
      );
      if (operation === "delete") manager.forget(sessionId);
      return { ok: true, result: result ?? null };
    } catch (error) {
      const data = (error as { gwData?: Record<string, unknown> }).gwData;
      if (
        attempt === 0 &&
        (data?.reason === "revision_conflict" || data?.reason === "stale_generation") &&
        typeof data.revision === "number"
      ) {
        revision = data.revision;
        if (typeof data.execution_generation === "number") generation = data.execution_generation;
        continue;
      }
      return classify(error);
    }
  }
  return { ok: false, status: 502, reason: "revision_conflict" };
}

export function classify(error: unknown): { ok: false; status: number; reason: string } {
  const kind = (error as { gwStatus?: string }).gwStatus ?? "error";
  const data = (error as { gwData?: Record<string, unknown> }).gwData;
  const base = typeof data?.reason === "string" ? data.reason : error instanceof Error ? error.message : "gateway error";
  // The refusal names the check that fired (field/detail) — no secrets, safe to surface.
  const extra = [data?.field, data?.detail].filter((v): v is string => typeof v === "string" && v.length > 0);
  const reason = safeGatewayReason(extra.length > 0 ? `${base} (${extra.join(": ")})` : base);
  if (kind === "timeout") return { ok: false, status: 504, reason: "timeout" };
  if (kind === "disconnected" || kind === "unconfigured") return { ok: false, status: 503, reason: kind };
  const busy = /busy|running|idle|lease/i.test(reason);
  return { ok: false, status: busy ? 409 : 502, reason };
}
