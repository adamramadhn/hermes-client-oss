/**
 * Widget action contract (POST /api/widget/action) — validation + mapping
 * onto the shared control plumbing (lib/gateway/control.ts). Pure: the
 * control runner is injected, so tests never touch a gateway.
 */
import { mergeParkedApprovals, parkedApprovals, replayedApprovals } from "@/lib/gateway/prompts";
import type { ApprovalRequestPayload } from "@/lib/gateway/types";

export const WIDGET_ACTIONS = ["approve", "deny", "interrupt"] as const;
export type WidgetActionName = (typeof WIDGET_ACTIONS)[number];

export type WidgetAction =
  | { action: "approve" | "deny"; session_id: string; request_id: string }
  | { action: "interrupt"; session_id: string };

const MAX_ID = 256;

function idField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MAX_ID ? trimmed : null;
}

/** Validate an untrusted JSON body. Reasons are short machine codes. */
export function parseWidgetAction(body: unknown): { ok: true; value: WidgetAction } | { ok: false; reason: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "invalid_body" };
  const b = body as Record<string, unknown>;
  if (typeof b.action !== "string" || !b.action) return { ok: false, reason: "missing_action" };
  if (!(WIDGET_ACTIONS as readonly string[]).includes(b.action)) return { ok: false, reason: "unsupported_action" };
  const sessionId = idField(b.session_id);
  if (!sessionId) return { ok: false, reason: "missing_session_id" };
  if (b.action === "interrupt") return { ok: true, value: { action: "interrupt", session_id: sessionId } };
  const requestId = idField(b.request_id);
  if (!requestId) return { ok: false, reason: "missing_request_id" };
  return { ok: true, value: { action: b.action as "approve" | "deny", session_id: sessionId, request_id: requestId } };
}

export type ControlRunner = (
  action: string,
  body: Record<string, unknown>
) => Promise<{ ok: true; result: unknown } | { ok: false; reason: string }>;

export type WidgetActionResult = { ok: true } | { ok: false; status: 409 | 503; reason: string };

/**
 * Approval list from an `approval.pending` (control `replay`) result,
 * normalised to `prompt_id` (the live gateway names it `request_id`). The
 * generation is only present when the row carries one — pass the snapshot's
 * current generation via `replayedApprovals` when it is needed.
 */
export function pendingApprovals(result: unknown, fallbackGeneration: number | null = null): ApprovalRequestPayload[] {
  return replayedApprovals(result, fallbackGeneration);
}

/** Raw ids (`prompt_id` / `request_id`) listed by an `approval.pending` result. */
function listedIds(result: unknown): string[] {
  const list = (result as { approvals?: unknown } | null)?.approvals;
  if (!Array.isArray(list)) return [];
  return list.flatMap((a) => {
    const r = (a ?? {}) as Record<string, unknown>;
    const id = typeof r.prompt_id === "string" && r.prompt_id ? r.prompt_id : r.request_id;
    return typeof id === "string" && id ? [id] : [];
  });
}

/** The widget's `request_id` is the gateway prompt id (`approval.received` uses it the same way). */
export function approvalRequestId(a: ApprovalRequestPayload & { request_id?: unknown }): string {
  return typeof a.request_id === "string" && a.request_id ? a.request_id : a.prompt_id;
}

/**
 * Map a widget action onto control verbs:
 *   approve/deny → replay (find the pending prompt) [→ prompts for its generation] → approve {choice once|deny}
 *   interrupt    → prompts (current execution generation)            → interrupt
 */
export async function performWidgetAction(action: WidgetAction, run: ControlRunner): Promise<WidgetActionResult> {
  if (action.action === "interrupt") {
    const snap = await run("prompts", { session_id: action.session_id });
    if (!snap.ok) return { ok: false, status: 503, reason: snap.reason };
    const generation = (snap.result as { execution_generation?: unknown } | null)?.execution_generation;
    if (typeof generation !== "number") return { ok: false, status: 409, reason: "not_running" };
    const done = await run("interrupt", { session_id: action.session_id, execution_generation: generation });
    return done.ok ? { ok: true } : { ok: false, status: 503, reason: done.reason };
  }

  const pending = await run("replay", { session_id: action.session_id });
  if (!pending.ok) return { ok: false, status: 503, reason: pending.reason };
  let prompt = pendingApprovals(pending.result).find((a) => approvalRequestId(a) === action.request_id);
  if (!prompt && listedIds(pending.result).includes(action.request_id)) {
    // Listed but without a generation (the live `approval.pending` shape):
    // the resume snapshot carries it.
    const snap = await run("prompts", { session_id: action.session_id });
    if (!snap.ok) return { ok: false, status: 503, reason: snap.reason };
    const r = (snap.result ?? {}) as { prompts?: unknown; execution_generation?: unknown };
    const generation = typeof r.execution_generation === "number" ? r.execution_generation : null;
    prompt = mergeParkedApprovals(parkedApprovals(r.prompts), pendingApprovals(pending.result, generation)).find(
      (a) => a.prompt_id === action.request_id
    );
  }
  if (!prompt || typeof prompt.execution_generation !== "number") {
    return { ok: false, status: 409, reason: "approval_not_found" };
  }
  const done = await run("approve", {
    session_id: action.session_id,
    execution_generation: prompt.execution_generation,
    prompt_id: prompt.prompt_id,
    choice: action.action === "approve" ? "once" : "deny",
  });
  return done.ok ? { ok: true } : { ok: false, status: 503, reason: done.reason };
}
