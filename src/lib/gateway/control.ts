/**
 * SERVER-ONLY session-control RPCs over the manager WebSocket — the single
 * plumbing behind POST /api/gw/control AND the widget action API.
 * Wire contract verified against gateway/session_controls.py,
 * gateway/session_queued_controls.py and tui_gateway/contracts/canonical*.
 *
 * Body: { action: ..., ...params } — strict key sets per action:
 *   approve  { session_id, execution_generation, prompt_id, choice }   (approval.respond)
 *   clarify  { session_id, execution_generation, prompt_id, answer }   (clarify.respond)
 *   ack      { session_id, request_id }                                (approval.received)
 *   replay   { session_id }                                            (approval.pending)
 *   prompts  { session_id }                                            (session.resume snapshot poll →
 *                                                                       { prompts, execution_generation };
 *                                                                       approval.pending lists approvals
 *                                                                       only — a parked CLARIFY is in
 *                                                                       the resume snapshot's `prompts`)
 *   interrupt{ session_id, execution_generation }                      (session.interrupt)
 *   steer    { session_id, admission_id }                              (prompt.steer_queued)
 *   cancel   { session_id, admission_id }                              (prompt.cancel)
 *   replace  { session_id, admission_id, text }                        (prompt.replace_queued;
 *                                                                       submission_id minted here)
 */
import { randomUUID } from "node:crypto";

import { getGatewayManager } from "@/lib/gateway/manager";
import { safeErrorReason } from "@/lib/gateway/safe-reason";

interface ControlHandler {
  method: string;
  params: (body: Record<string, unknown>) => Record<string, unknown>;
  timeout?: number;
  /** Trim a large RPC result to what the browser needs. */
  select?: (result: unknown) => unknown;
}

const HANDLERS: Record<string, ControlHandler> = {
  approve: {
    method: "approval.respond",
    params: (b) => ({
      session_id: b.session_id,
      execution_generation: b.execution_generation,
      prompt_id: b.prompt_id,
      choice: b.choice,
    }),
  },
  clarify: {
    method: "clarify.respond",
    params: (b) => ({
      session_id: b.session_id,
      execution_generation: b.execution_generation,
      prompt_id: b.prompt_id,
      answer: b.answer,
    }),
  },
  ack: {
    method: "approval.received",
    params: (b) => ({ session_id: b.session_id, request_id: b.request_id }),
    timeout: 8000,
  },
  replay: {
    method: "approval.pending",
    params: (b) => ({ session_id: b.session_id }),
    timeout: 8000,
  },
  // Re-attach is idempotent on the gateway (same subscription per actor,
  // gateway/session_authority.py attach) — a "snapshot poll on this
  // attachment". omit_messages: no transcript read.
  prompts: {
    method: "session.resume",
    params: (b) => ({ session_id: b.session_id, omit_messages: true }),
    timeout: 15_000,
    select: (result) => {
      const r = (result ?? {}) as { prompts?: unknown; execution_generation?: unknown };
      return {
        prompts: Array.isArray(r.prompts) ? r.prompts : [],
        execution_generation: typeof r.execution_generation === "number" ? r.execution_generation : null,
      };
    },
  },
  interrupt: {
    method: "session.interrupt",
    params: (b) => ({ session_id: b.session_id, execution_generation: b.execution_generation }),
    timeout: 15_000,
  },
  steer: {
    method: "prompt.steer_queued",
    params: (b) => ({ session_id: b.session_id, admission_id: b.admission_id }),
    timeout: 15_000,
  },
  cancel: {
    method: "prompt.cancel",
    params: (b) => ({ session_id: b.session_id, admission_id: b.admission_id }),
    timeout: 15_000,
  },
  replace: {
    method: "prompt.replace_queued",
    params: (b) => ({
      session_id: b.session_id,
      admission_id: b.admission_id,
      submission_id: randomUUID(),
      text: b.text,
    }),
    timeout: 15_000,
  },
};

export type ControlOutcome =
  | { ok: true; result: unknown }
  | { ok: false; kind: "unknown_action" | "gateway"; reason: string };

export function isControlAction(action: string): boolean {
  return Object.prototype.hasOwnProperty.call(HANDLERS, action);
}

/** Run one control action. Never throws. */
export async function runControl(action: string, body: Record<string, unknown>): Promise<ControlOutcome> {
  const handler = isControlAction(action) ? HANDLERS[action] : undefined;
  if (!handler) return { ok: false, kind: "unknown_action", reason: `unknown action: ${action || "(none)"}` };

  const manager = getGatewayManager();
  manager.ensureConnected();
  // Control verbs are generation/authorization fenced; attaching first keeps
  // settled events (approval.settled / session.info) flowing to this socket.
  const sessionId = typeof body.session_id === "string" ? body.session_id : "";
  if (sessionId) {
    await manager.resumeSession(sessionId);
  }
  try {
    const raw = await manager.rpc(handler.method, handler.params(body), handler.timeout ?? 30_000);
    return { ok: true, result: (handler.select ? handler.select(raw) : raw) ?? null };
  } catch (error) {
    const kind = (error as { gwStatus?: string }).gwStatus ?? "error";
    // Gateway refusals (invalid_params / stale_generation / …) are short reasons,
    // but transport errors can carry internal URLs — always sanitized.
    const message = safeErrorReason(error);
    return { ok: false, kind: "gateway", reason: kind === "timeout" ? "timeout" : message };
  }
}
