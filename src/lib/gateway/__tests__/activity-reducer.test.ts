import { describe, expect, it } from "vitest";

import { IDLE_ACTIVITY, reduceActivity, statusOf } from "@/lib/gateway/activity-reducer";

describe("activity reducer (shared by beranda + widget)", () => {
  it("tracks a turn through approval back to idle", () => {
    let a = reduceActivity(IDLE_ACTIVITY, { type: "message.start", session_id: "s" });
    expect(statusOf(a)).toBe("working");
    a = reduceActivity(a, { type: "approval.request", session_id: "s" });
    expect(statusOf(a)).toBe("approval");
    a = reduceActivity(a, { type: "approval.settled", session_id: "s" });
    expect(statusOf(a)).toBe("working");
    a = reduceActivity(a, { type: "message.complete", session_id: "s" });
    expect(statusOf(a)).toBe("idle");
  });

  it("session.info running flag and mid-turn frames", () => {
    expect(statusOf(reduceActivity(IDLE_ACTIVITY, { type: "tool.start" }))).toBe("working");
    expect(statusOf(reduceActivity(IDLE_ACTIVITY, { type: "subagent.start" }))).toBe("idle");
    const on = reduceActivity(IDLE_ACTIVITY, { type: "session.info", payload: { running: true } });
    expect(statusOf(reduceActivity(on, { type: "session.info", payload: { running: false } }))).toBe("idle");
    expect(reduceActivity(on, { type: "session.info", payload: {} })).toBe(on);
  });
});
