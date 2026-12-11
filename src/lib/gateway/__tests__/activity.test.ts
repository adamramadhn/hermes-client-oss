import { beforeEach, describe, expect, it, vi } from "vitest";

// Module keeps state in a singleton map: reload fresh per test.
let mod: typeof import("@/lib/gateway/activity");
beforeEach(async () => {
  vi.resetModules();
  mod = await import("@/lib/gateway/activity");
});

describe("session activity", () => {
  it("cold sessions are idle", () => {
    expect(mod.deriveStatus("s")).toBe("idle");
  });
  it("start -> working, complete -> idle", () => {
    mod.applyActivityEvent({ type: "message.start", session_id: "s" });
    expect(mod.deriveStatus("s")).toBe("working");
    mod.applyActivityEvent({ type: "message.complete", session_id: "s" });
    expect(mod.deriveStatus("s")).toBe("idle");
    expect(mod.getSessionActivity("s")).toBeUndefined();
  });
  it("approval outranks working and settles back", () => {
    mod.applyActivityEvent({ type: "approval.request", session_id: "s" });
    expect(mod.deriveStatus("s")).toBe("approval");
    mod.applyActivityEvent({ type: "approval.settled", session_id: "s" });
    expect(mod.deriveStatus("s")).toBe("working");
  });
  it("mid-turn frames imply working; subagent frames do not", () => {
    mod.applyActivityEvent({ type: "subagent.progress", session_id: "a" });
    expect(mod.deriveStatus("a")).toBe("idle");
    mod.applyActivityEvent({ type: "tool.start", session_id: "a" });
    expect(mod.deriveStatus("a")).toBe("working");
  });
  it("session.info running flag is honored", () => {
    mod.applyActivityEvent({ type: "session.info", session_id: "s", payload: { running: true } });
    expect(mod.deriveStatus("s")).toBe("working");
    mod.applyActivityEvent({ type: "session.info", session_id: "s", payload: { running: false } });
    expect(mod.deriveStatus("s")).toBe("idle");
  });
  it("events without session id are ignored and version bumps only on change", () => {
    const v = mod.getActivityVersion();
    mod.applyActivityEvent({ type: "message.start" });
    mod.applyActivityEvent({ type: "message.complete", session_id: "x" });
    expect(mod.getActivityVersion()).toBe(v);
  });
});
