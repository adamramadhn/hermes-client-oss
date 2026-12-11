/**
 * Pure per-session activity reducer — the ONE rule set behind the "working"
 * / "approval" badges. Shared by the browser store (lib/gateway/activity.ts,
 * beranda + rail) and the server tracker (lib/gateway/activity-server.ts,
 * widget summary), so both derive status identically. No DOM, no Node APIs.
 */
import type { GatewayEvent, SessionInfoPayload } from "@/lib/gateway/types";

export interface SessionActivity {
  running: boolean;
  approvalPending: boolean;
}

export const IDLE_ACTIVITY: SessionActivity = { running: false, approvalPending: false };

/**
 * Frames that only ever fire mid-turn. `subagent.*` is excluded: a background
 * subagent can outlive its turn and publishes without an execution stamp.
 */
export const TURN_FRAMES = new Set([
  "message.delta",
  "message.interim",
  "tool.generating",
  "tool.start",
  "tool.progress",
  "tool.complete",
  "agent.step",
  "thinking.delta",
  "reasoning.delta",
]);

/** Next activity for `event` (returns `prev` itself when nothing changes). */
export function reduceActivity(prev: SessionActivity, event: GatewayEvent): SessionActivity {
  switch (event.type) {
    case "message.start":
      return { ...prev, running: true };
    case "message.complete":
      return { ...IDLE_ACTIVITY };
    case "approval.request":
      return { ...prev, running: true, approvalPending: true };
    case "approval.settled":
      return { ...prev, approvalPending: false };
    case "session.info": {
      const payload = event.payload as SessionInfoPayload | undefined;
      if (typeof payload?.running === "boolean") return { ...prev, running: payload.running === true };
      return prev;
    }
    default:
      if (TURN_FRAMES.has(event.type) && !prev.running) return { ...prev, running: true };
      return prev;
  }
}

/** Badge status: approval > working > idle. */
export function statusOf(value: SessionActivity | undefined): "working" | "approval" | "idle" {
  if (!value) return "idle";
  if (value.approvalPending) return "approval";
  return value.running ? "working" : "idle";
}
