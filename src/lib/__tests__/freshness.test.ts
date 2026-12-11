import { describe, expect, it } from "vitest";

import {
  AUTO_RELOAD_IDLE_MS,
  canResyncTranscript,
  isNewBuild,
  mergeResyncedTranscript,
  RESUME_MIN_INTERVAL_MS,
  RESYNC_AFTER_SEND_GRACE_MS,
  shouldAutoReload,
  shouldRefetch,
} from "@/lib/pwa/freshness";
import type { LiveMessage } from "@/lib/gateway/types";

const msg = (id: string, role: LiveMessage["role"], text: string): LiveMessage => ({
  id,
  role,
  text,
  status: "complete",
});

describe("shouldRefetch", () => {
  it("always allows the first visible refetch", () => {
    expect(shouldRefetch({ now: 1000, lastAt: null, visible: true })).toBe(true);
  });
  it("never refetches while hidden", () => {
    expect(shouldRefetch({ now: 1000, lastAt: null, visible: false })).toBe(false);
  });
  it("throttles within the minimum interval", () => {
    expect(shouldRefetch({ now: 1000 + RESUME_MIN_INTERVAL_MS - 1, lastAt: 1000, visible: true })).toBe(false);
    expect(shouldRefetch({ now: 1000 + RESUME_MIN_INTERVAL_MS, lastAt: 1000, visible: true })).toBe(true);
  });
  it("honours a custom interval", () => {
    expect(shouldRefetch({ now: 5000, lastAt: 0, visible: true, minIntervalMs: 10_000 })).toBe(false);
  });
});

describe("isNewBuild", () => {
  it("detects a different real build id", () => {
    expect(isNewBuild("abc", "def")).toBe(true);
  });
  it("ignores same / missing / dev ids", () => {
    expect(isNewBuild("abc", "abc")).toBe(false);
    expect(isNewBuild(null, "abc")).toBe(false);
    expect(isNewBuild("abc", null)).toBe(false);
    expect(isNewBuild("development", "abc")).toBe(false);
  });
});

describe("shouldAutoReload", () => {
  const base = {
    visible: true,
    busy: false,
    idleMs: AUTO_RELOAD_IDLE_MS,
    serverBuildId: "new",
    reloadedFor: null as string | null,
  };
  it("reloads when visible, idle and not busy", () => {
    expect(shouldAutoReload(base)).toBe(true);
  });
  it("never reloads mid-turn / voice", () => {
    expect(shouldAutoReload({ ...base, busy: true })).toBe(false);
  });
  it("never reloads while hidden", () => {
    expect(shouldAutoReload({ ...base, visible: false })).toBe(false);
  });
  it("waits for the idle threshold", () => {
    expect(shouldAutoReload({ ...base, idleMs: AUTO_RELOAD_IDLE_MS - 1 })).toBe(false);
  });
  it("reloads at most once per server build (anti-loop)", () => {
    expect(shouldAutoReload({ ...base, reloadedFor: "new" })).toBe(false);
    expect(shouldAutoReload({ ...base, reloadedFor: "older" })).toBe(true);
  });
});

describe("canResyncTranscript", () => {
  const idle = { streaming: false, hasLiveTurn: false, sending: false, now: 100_000, lastSendAt: 0 };
  it("allows resync when idle", () => {
    expect(canResyncTranscript(idle)).toBe(true);
  });
  it("blocks while streaming, mid-turn or sending", () => {
    expect(canResyncTranscript({ ...idle, streaming: true })).toBe(false);
    expect(canResyncTranscript({ ...idle, hasLiveTurn: true })).toBe(false);
    expect(canResyncTranscript({ ...idle, sending: true })).toBe(false);
  });
  it("blocks shortly after a send", () => {
    expect(canResyncTranscript({ ...idle, lastSendAt: idle.now - RESYNC_AFTER_SEND_GRACE_MS + 1 })).toBe(false);
    expect(canResyncTranscript({ ...idle, lastSendAt: idle.now - RESYNC_AFTER_SEND_GRACE_MS })).toBe(true);
  });
});

describe("mergeResyncedTranscript", () => {
  it("returns null when nothing visible changed (ids may differ)", () => {
    const current = [msg("live-user-1", "user", "hi"), msg("live-2", "assistant", "hello")];
    const server = [msg("r1", "user", "hi"), msg("r2", "assistant", "hello")];
    expect(mergeResyncedTranscript(current, server)).toBeNull();
  });
  it("takes the server transcript when it has new rows", () => {
    const current = [msg("r1", "user", "hi"), msg("r2", "assistant", "hello")];
    const server = [...current, msg("r3", "user", "more"), msg("r4", "assistant", "done")];
    expect(mergeResyncedTranscript(current, server)).toEqual(server);
  });
  it("keeps a trailing optimistic bubble the server does not know yet", () => {
    const pending = msg("live-user-9", "user", "not persisted");
    const current = [msg("r1", "user", "hi"), pending];
    const server = [msg("r1", "user", "hi"), msg("r2", "assistant", "reply")];
    expect(mergeResyncedTranscript(current, server)).toEqual([...server, pending]);
  });
  it("drops an optimistic bubble once the server has it", () => {
    const current = [msg("r1", "user", "hi"), msg("live-user-9", "user", "sent")];
    const server = [msg("r1", "user", "hi"), msg("r9", "user", "sent"), msg("r10", "assistant", "ok")];
    expect(mergeResyncedTranscript(current, server)).toEqual(server);
  });
});
