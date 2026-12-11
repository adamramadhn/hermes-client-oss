/**
 * Pure state helpers for live approval / clarify prompts and the queued
 * admissions list. Kept React-free so the rules are unit-testable.
 */
import type {
  ApprovalRequestPayload,
  ClarifyRequestPayload,
  QueuedAdmission,
} from "@/lib/gateway/types";
import { NOTICE_DISPLAY_KINDS, isInternalNoticeText } from "@/lib/gateway/internal-notice";

export interface ApprovalPrompt extends ApprovalRequestPayload {
  /** Decision we sent or that settled remotely (null = pending). */
  decision: string | null;
  busy: boolean;
  error: string | null;
}

export interface ClarifyPrompt extends ClarifyRequestPayload {
  answered: string | null;
  busy: boolean;
  error: string | null;
}

type Prompt = { prompt_id: string; busy: boolean; error: string | null };

/** Add a new approval unless one with the same id is already shown. */
export function addApproval(prev: ApprovalPrompt[], prompt: ApprovalRequestPayload): ApprovalPrompt[] {
  if (prev.some((p) => p.prompt_id === prompt.prompt_id)) return prev;
  return [...prev, { ...prompt, decision: null, busy: false, error: null }];
}

export function addClarify(prev: ClarifyPrompt[], prompt: ClarifyRequestPayload): ClarifyPrompt[] {
  if (prev.some((p) => p.prompt_id === prompt.prompt_id)) return prev;
  return [...prev, { ...prompt, answered: null, busy: false, error: null }];
}

/**
 * Clarify prompts still parked on the gateway, from a `session.resume`
 * snapshot's `prompts` (PendingControls.snapshot: {kind, prompt_id,
 * execution_generation, question, choices, multi_select}). Approvals are
 * skipped here — `approval.pending` already replays those (with the ack).
 */
export function parkedClarifies(prompts: unknown): ClarifyRequestPayload[] {
  if (!Array.isArray(prompts)) return [];
  const out: ClarifyRequestPayload[] = [];
  for (const raw of prompts) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    if (p.kind !== "clarify" || typeof p.prompt_id !== "string" || !p.prompt_id) continue;
    if (typeof p.execution_generation !== "number") continue;
    out.push({
      kind: "clarify",
      prompt_id: p.prompt_id,
      execution_generation: p.execution_generation,
      question: typeof p.question === "string" ? p.question : undefined,
      choices: Array.isArray(p.choices) ? p.choices.filter((c): c is string => typeof c === "string") : undefined,
      multi_select: p.multi_select === true,
      timeout_s: typeof p.timeout_s === "number" ? p.timeout_s : undefined,
    });
  }
  return out;
}

/**
 * Approvals still parked on the gateway, from a `session.resume` snapshot's
 * `prompts` (kind "approval": prompt_id + execution_generation + command …).
 * This is the ONLY parked-approval source that carries the generation the
 * `approval.respond` RPC needs.
 */
export function parkedApprovals(prompts: unknown): ApprovalRequestPayload[] {
  if (!Array.isArray(prompts)) return [];
  const out: ApprovalRequestPayload[] = [];
  for (const raw of prompts) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    if (p.kind !== "approval" || typeof p.prompt_id !== "string" || !p.prompt_id) continue;
    if (typeof p.execution_generation !== "number") continue;
    out.push({
      kind: "approval",
      prompt_id: p.prompt_id,
      execution_generation: p.execution_generation,
      command: typeof p.command === "string" ? p.command : undefined,
      description: typeof p.description === "string" ? p.description : undefined,
      choices: Array.isArray(p.choices) ? p.choices.filter((c): c is string => typeof c === "string") : undefined,
      timeout_s: typeof p.timeout_s === "number" ? p.timeout_s : undefined,
    });
  }
  return out;
}

/**
 * Approvals from an `approval.pending` (control `replay`) result. The live
 * gateway answers `{ request_id, command, description, choices,
 * allow_permanent }` — NO `prompt_id`, NO `execution_generation`
 * (gateway/session_ancillary.py). `request_id` IS the prompt id; the
 * generation falls back to the session's current one from the resume
 * snapshot (parked prompts are pruned to the current generation). Rows with
 * no usable id or generation are dropped: they could never be answered.
 */
export function replayedApprovals(result: unknown, fallbackGeneration: number | null): ApprovalRequestPayload[] {
  const list = (result as { approvals?: unknown } | null)?.approvals;
  if (!Array.isArray(list)) return [];
  const out: ApprovalRequestPayload[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const id =
      typeof p.prompt_id === "string" && p.prompt_id
        ? p.prompt_id
        : typeof p.request_id === "string" && p.request_id
          ? p.request_id
          : null;
    const generation = typeof p.execution_generation === "number" ? p.execution_generation : fallbackGeneration;
    if (!id || typeof generation !== "number") continue;
    out.push({
      kind: "approval",
      prompt_id: id,
      execution_generation: generation,
      command: typeof p.command === "string" ? p.command : undefined,
      description: typeof p.description === "string" ? p.description : undefined,
      choices: Array.isArray(p.choices) ? p.choices.filter((c): c is string => typeof c === "string") : undefined,
      timeout_s: typeof p.timeout_s === "number" ? p.timeout_s : undefined,
    });
  }
  return out;
}

/** Snapshot approvals first (authoritative generation), then replay-only ones; deduped by prompt_id. */
export function mergeParkedApprovals(
  snapshot: readonly ApprovalRequestPayload[],
  replay: readonly ApprovalRequestPayload[]
): ApprovalRequestPayload[] {
  const out = [...snapshot];
  for (const a of replay) if (!out.some((b) => b.prompt_id === a.prompt_id)) out.push(a);
  return out;
}

/**
 * Reconnect reconcile: a card still pending locally whose prompt is no
 * longer parked on the gateway was settled while we were not listening
 * (timeout, another client) — close it. Only call with a SUCCESSFUL read.
 * `candidates` limits it to cards that already existed when the read
 * started (a prompt arriving live mid-read must not be closed).
 */
export function settleMissingApprovals(
  prev: ApprovalPrompt[],
  parkedIds: ReadonlySet<string>,
  candidates?: ReadonlySet<string>
): ApprovalPrompt[] {
  const stale = (p: ApprovalPrompt) =>
    !p.decision && !p.busy && !parkedIds.has(p.prompt_id) && (!candidates || candidates.has(p.prompt_id));
  if (!prev.some(stale)) return prev;
  return prev.map((p) => (stale(p) ? { ...p, decision: "settled" } : p));
}

export function settleMissingClarifies(
  prev: ClarifyPrompt[],
  parkedIds: ReadonlySet<string>,
  candidates?: ReadonlySet<string>
): ClarifyPrompt[] {
  const stale = (p: ClarifyPrompt) =>
    p.answered === null && !p.busy && !parkedIds.has(p.prompt_id) && (!candidates || candidates.has(p.prompt_id));
  if (!prev.some(stale)) return prev;
  return prev.map((p) => (stale(p) ? { ...p, answered: "" } : p));
}

/** Settled elsewhere (another client, timeout): close it if still pending. */
export function settleApproval(prev: ApprovalPrompt[], promptId: string): ApprovalPrompt[] {
  return prev.map((p) => (p.prompt_id === promptId && !p.decision ? { ...p, decision: "settled", busy: false } : p));
}

export function settleClarify(prev: ClarifyPrompt[], promptId: string): ClarifyPrompt[] {
  return prev.map((p) => (p.prompt_id === promptId && p.answered === null ? { ...p, answered: "", busy: false } : p));
}

/** Optimistic busy while the RPC is in flight. */
export function markBusy<T extends Prompt>(prev: T[], promptId: string): T[] {
  return prev.map((p) => (p.prompt_id === promptId ? { ...p, busy: true, error: null } : p));
}

/** Apply the RPC outcome: `done` fields on success, the reason on failure. */
export function resolvePrompt<T extends Prompt>(
  prev: T[],
  promptId: string,
  result: { ok: true } | { ok: false; reason: string },
  done: Partial<T>
): T[] {
  return prev.map((p) =>
    p.prompt_id !== promptId ? p : result.ok ? { ...p, ...done, busy: false } : { ...p, busy: false, error: result.reason }
  );
}

/** Pending admissions the composer should show as chips. */
export function visibleQueued(pending: QueuedAdmission[]): QueuedAdmission[] {
  return pending.filter(
    (row) =>
      ((row.status ?? "queued") === "queued" || row.steering === true) &&
      // A parked gateway notification is not the user's queued message: no edit/steer chip.
      !(row.display_kind && NOTICE_DISPLAY_KINDS.has(row.display_kind)) &&
      !isInternalNoticeText(row.text)
  );
}
