import { describe, expect, it } from "vitest";

import {
  EMPTY_SERVER_STATUS,
  LIVE_GRACE_MS,
  SETTLED_TOMBSTONE_MS,
  applyServerStatusEvent,
  applySnapshot,
  mergeStatus,
  serverStatusOf,
} from "@/lib/gateway/server-status";
import type { GatewayEvent } from "@/lib/gateway/types";
import type { WidgetAttentionItemInternal } from "@/lib/widget/summary";

const approval = (session: string, id: string): WidgetAttentionItemInternal => ({
  session_id: session,
  title: "t",
  kind: "approval",
  request_id: id,
  command: "ls",
  description: null,
  execution_generation: 2,
  prompt_id: id,
});
const clarify = (session: string, id: string): WidgetAttentionItemInternal => ({
  session_id: session,
  title: "t",
  kind: "clarify",
  request_id: null,
  command: null,
  description: "Lanjut?",
  execution_generation: null,
  prompt_id: id,
});
const ev = (type: string, session: string, payload?: unknown): GatewayEvent =>
  ({ type, session_id: session, payload }) as GatewayEvent;

describe("cold load (no live frames)", () => {
  it("a parked approval / clarify from the server makes the session need attention", () => {
    const s = applySnapshot(
      EMPTY_SERVER_STATUS,
      { attention: [approval("a", "p1"), clarify("c", "q1")], running: [{ session_id: "r", title: "x" }] },
      1000
    );
    expect(serverStatusOf(s, "a")).toBe("approval");
    expect(serverStatusOf(s, "c")).toBe("approval");
    expect(serverStatusOf(s, "r")).toBe("working");
    expect(serverStatusOf(s, "none")).toBe("idle");
    // Live store says idle on a cold load: the merged badge still says approval.
    expect(mergeStatus("idle", serverStatusOf(s, "a"))).toBe("approval");
  });

  it("a new snapshot without the prompt clears it (settled while nobody watched)", () => {
    const a = applySnapshot(EMPTY_SERVER_STATUS, { attention: [approval("a", "p1")], running: [] }, 1000);
    const b = applySnapshot(a, { attention: [], running: [] }, 40_000);
    expect(serverStatusOf(b, "a")).toBe("idle");
  });

  it("older servers without prompt_id still map approvals by request_id", () => {
    const item = { ...approval("a", "p1"), prompt_id: undefined };
    const s = applySnapshot(EMPTY_SERVER_STATUS, { attention: [item], running: [] }, 0);
    expect(s.marks[0].promptId).toBe("p1");
  });
});

describe("live frames on top of the server view", () => {
  it("settled anywhere removes the mark at once and a stale snapshot cannot resurrect it", () => {
    let s = applySnapshot(EMPTY_SERVER_STATUS, { attention: [approval("a", "p1")], running: [] }, 0);
    s = applyServerStatusEvent(s, ev("approval.settled", "a", { prompt_id: "p1" }), 100);
    expect(serverStatusOf(s, "a")).toBe("idle");
    // Server reused a 5 s old collection that still lists p1.
    s = applySnapshot(s, { attention: [approval("a", "p1")], running: [] }, 2000);
    expect(serverStatusOf(s, "a")).toBe("idle");
    // Tombstone expires eventually (a prompt id is never reused, this is just GC).
    s = applySnapshot(s, { attention: [], running: [] }, 100 + SETTLED_TOMBSTONE_MS);
    expect(s.settled).toEqual({});
  });

  it("clarify.settled clears a parked clarify", () => {
    let s = applySnapshot(EMPTY_SERVER_STATUS, { attention: [clarify("c", "q1")], running: [] }, 0);
    s = applyServerStatusEvent(s, ev("clarify.settled", "c", { prompt_id: "q1" }), 10);
    expect(serverStatusOf(s, "c")).toBe("idle");
  });

  it("a live request shows immediately and survives a snapshot that predates it", () => {
    let s = applyServerStatusEvent(EMPTY_SERVER_STATUS, ev("clarify.request", "c", { prompt_id: "q9" }), 1000);
    expect(serverStatusOf(s, "c")).toBe("approval");
    s = applySnapshot(s, { attention: [], running: [] }, 3000);
    expect(serverStatusOf(s, "c")).toBe("approval");
    // …but not forever: a later snapshot that still lacks it wins.
    s = applySnapshot(s, { attention: [], running: [] }, 1000 + LIVE_GRACE_MS);
    expect(serverStatusOf(s, "c")).toBe("idle");
  });

  it("message.complete clears the session's marks and running; a stale running snapshot is ignored briefly", () => {
    let s = applySnapshot(
      EMPTY_SERVER_STATUS,
      { attention: [approval("a", "p1")], running: [{ session_id: "a", title: "x" }] },
      0
    );
    s = applyServerStatusEvent(s, ev("message.complete", "a"), 500);
    expect(serverStatusOf(s, "a")).toBe("idle");
    s = applySnapshot(s, { attention: [approval("a", "p1")], running: [{ session_id: "a", title: "x" }] }, 1500);
    expect(serverStatusOf(s, "a")).toBe("idle");
    // A new turn lifts the turn-ended guard.
    s = applyServerStatusEvent(s, ev("message.start", "a"), 2000);
    s = applySnapshot(s, { attention: [], running: [{ session_id: "a", title: "x" }] }, 2500);
    expect(serverStatusOf(s, "a")).toBe("working");
  });

  it("returns the same state for irrelevant frames (no re-render)", () => {
    const s = applySnapshot(EMPTY_SERVER_STATUS, { attention: [], running: [] }, 0);
    expect(applyServerStatusEvent(s, ev("message.delta", "a"), 1)).toBe(s);
    expect(applyServerStatusEvent(s, ev("approval.request", "a", {}), 1)).toBe(s);
  });
});

describe("mergeStatus", () => {
  it("approval > working > idle across live and server", () => {
    expect(mergeStatus("working", "approval")).toBe("approval");
    expect(mergeStatus("approval", "idle")).toBe("approval");
    expect(mergeStatus("idle", "working")).toBe("working");
    expect(mergeStatus("idle", "idle")).toBe("idle");
  });
});
