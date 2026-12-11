"use client";

/** Live approval + clarify prompts for one session (state + RPC actions). */
import { useCallback, useEffect, useRef, useState } from "react";

import { postControl } from "@/lib/gateway/client";
import {
  addApproval,
  addClarify,
  markBusy,
  resolvePrompt,
  settleApproval,
  settleClarify,
  settleMissingApprovals,
  settleMissingClarifies,
  type ApprovalPrompt,
  type ClarifyPrompt,
} from "@/lib/gateway/prompts";
import type { ApprovalRequestPayload, ClarifyRequestPayload } from "@/lib/gateway/types";

export function useSessionPrompts(sessionId: string, onGeneration: (generation: number) => void) {
  const [approvals, setApprovals] = useState<ApprovalPrompt[]>([]);
  const [clarifies, setClarifies] = useState<ClarifyPrompt[]>([]);

  const mergeApproval = useCallback(
    (prompt: ApprovalRequestPayload) => {
      setApprovals((prev) => addApproval(prev, prompt));
      onGeneration(prompt.execution_generation);
    },
    [onGeneration]
  );

  const mergeClarify = useCallback(
    (prompt: ClarifyRequestPayload) => {
      setClarifies((prev) => addClarify(prev, prompt));
      onGeneration(prompt.execution_generation);
    },
    [onGeneration]
  );

  const settle = useCallback((promptId: string, kind: "approval" | "clarify") => {
    if (kind === "approval") setApprovals((prev) => settleApproval(prev, promptId));
    else setClarifies((prev) => settleClarify(prev, promptId));
  }, []);

  const latest = useRef({ approvals, clarifies });
  useEffect(() => {
    latest.current = { approvals, clarifies };
  }, [approvals, clarifies]);

  /** Prompt ids on screen right now — snapshot BEFORE a gateway read. */
  const knownIds = useCallback(
    () =>
      new Set([
        ...latest.current.approvals.map((p) => p.prompt_id),
        ...latest.current.clarifies.map((p) => p.prompt_id),
      ]),
    []
  );

  /** A successful gateway read lists what is still parked: close the other pre-existing pending cards. */
  const reconcile = useCallback(
    (parkedApprovalIds: ReadonlySet<string>, parkedClarifyIds: ReadonlySet<string>, candidates: ReadonlySet<string>) => {
      setApprovals((prev) => settleMissingApprovals(prev, parkedApprovalIds, candidates));
      setClarifies((prev) => settleMissingClarifies(prev, parkedClarifyIds, candidates));
    },
    []
  );

  const decideApproval = async (prompt: ApprovalPrompt, choice: string) => {
    // Optimistic busy, real decision only after the RPC ack.
    setApprovals((prev) => markBusy(prev, prompt.prompt_id));
    const result = await postControl("approve", {
      session_id: sessionId,
      execution_generation: prompt.execution_generation,
      prompt_id: prompt.prompt_id,
      choice,
    });
    setApprovals((prev) => resolvePrompt(prev, prompt.prompt_id, result, { decision: choice }));
  };

  const answerClarify = async (prompt: ClarifyPrompt, answer: string) => {
    setClarifies((prev) => markBusy(prev, prompt.prompt_id));
    const result = await postControl("clarify", {
      session_id: sessionId,
      execution_generation: prompt.execution_generation,
      prompt_id: prompt.prompt_id,
      answer,
    });
    setClarifies((prev) => resolvePrompt(prev, prompt.prompt_id, result, { answered: answer }));
  };

  return { approvals, clarifies, mergeApproval, mergeClarify, settle, knownIds, reconcile, decideApproval, answerClarify };
}
