import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { notifyWidgetSubscribers, onWidgetChange } from "@/lib/widget/events-bus";
import {
  createWidgetEventHub,
  handleWidgetEvents,
  sseFrame,
  type WidgetEventHub,
} from "@/lib/widget/events-server";
import type { WidgetSummaryInternal } from "@/lib/widget/summary";

// Dummy credential for tests only.
const TOKEN = "test-widget-token-dummy";
const readToken = async () => TOKEN;

function summary(n: number, extra: Partial<WidgetSummaryInternal> = {}): WidgetSummaryInternal {
  return {
    ok: true,
    generated_at: new Date(Date.UTC(2026, 10, 30, 3, 0, n)).toISOString(),
    attention: [
      {
        session_id: "s1",
        title: "Deploy",
        kind: "approval",
        request_id: "p1",
        command: "ls",
        description: null,
        execution_generation: 4,
      },
    ],
    running: [{ session_id: "s1", title: "Deploy" }],
    latest: [{ session_id: "s1", title: "Deploy", at: "2026-11-30T02:55:00.000Z" }],
    stats: { sessions_today: n, last_active_at: "2026-11-30T02:55:00.000Z" },
    ...extra,
  };
}

/** Collect whose result changes every call (stats.sessions_today = call count). */
function countingCollect() {
  let n = 0;
  return vi.fn(async () => ({ ok: true as const, summary: summary(++n) }));
}

function req(init: { auth?: string | null; ip?: string; signal?: AbortSignal } = {}) {
  const headers = new Headers({ "x-forwarded-for": init.ip ?? "10.0.0.1" });
  if (init.auth !== null) headers.set("authorization", init.auth ?? `Bearer ${TOKEN}`);
  return new Request("http://localhost/api/widget/events", { headers, signal: init.signal });
}

/** Read SSE frames as they arrive. */
function frames(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const out: { event: string; data: unknown; raw: string }[] = [];
  let buffer = "";
  let done = false;
  void (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (chunk.done) {
        done = true;
        return;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const raw = buffer.slice(0, cut + 2);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "";
        const data = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? "null");
        out.push({ event, data, raw });
      }
    }
  })();
  return { out, isDone: () => done, cancel: () => reader.cancel() };
}

let hub: WidgetEventHub;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/widget/events auth", () => {
  it.each([
    ["absent", null],
    ["wrong", "Bearer nope"],
  ])("401 JSON before any stream when bearer is %s", async (_l, auth) => {
    hub = createWidgetEventHub({ collect: countingCollect() });
    const res = await handleWidgetEvents(req({ auth }), { readToken, hub });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, reason: "unauthorized" });
    expect(text).not.toContain(TOKEN);
    expect(hub.size()).toBe(0);
  });

  it("401 when the token file is missing", async () => {
    hub = createWidgetEventHub({ collect: countingCollect() });
    const res = await handleWidgetEvents(req(), { readToken: async () => null, hub });
    expect(res.status).toBe(401);
  });
});

describe("SSE stream", () => {
  it("headers + immediate state frame in the exact summary shape", async () => {
    const collect = countingCollect();
    hub = createWidgetEventHub({ collect });
    const res = await handleWidgetEvents(req(), { readToken, hub });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-accel-buffering")).toBe("no");

    const s = frames(res);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.out).toHaveLength(1);
    expect(s.out[0].event).toBe("state");
    expect(s.out[0].raw).toMatch(/^event: state\ndata: \{.*\}\n\n$/);
    // Public contract: no internal execution_generation.
    expect(s.out[0].data).toEqual({
      ok: true,
      generated_at: "2026-11-30T03:00:01.000Z",
      attention: [
        { session_id: "s1", title: "Deploy", kind: "approval", request_id: "p1", command: "ls", description: null },
      ],
      running: [{ session_id: "s1", title: "Deploy" }],
      latest: [{ session_id: "s1", title: "Deploy", at: "2026-11-30T02:55:00.000Z" }],
      stats: { sessions_today: 1, last_active_at: "2026-11-30T02:55:00.000Z" },
    });
    await s.cancel();
  });

  it("sseFrame format", () => {
    expect(sseFrame("ping", {})).toBe("event: ping\ndata: {}\n\n");
  });

  it("notify → fresh state after the coalesce window (recomputed at send time)", async () => {
    const collect = countingCollect();
    const invalidate = vi.fn();
    hub = createWidgetEventHub({ collect, invalidate });
    const s = frames(await handleWidgetEvents(req(), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(0);
    hub.notify();
    await vi.advanceTimersByTimeAsync(999);
    expect(s.out).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(s.out.map((f) => f.event)).toEqual(["state", "state"]);
    expect((s.out[1].data as { stats: { sessions_today: number } }).stats.sessions_today).toBe(2);
    await s.cancel();
  });

  it("coalesces a burst into one state per ~1 s; a change mid-recompute sends once more", async () => {
    let release: (() => void) | null = null;
    let n = 0;
    const collect = vi.fn(async () => {
      n += 1;
      if (n === 2) await new Promise<void>((r) => (release = r)); // slow recompute
      return { ok: true as const, summary: summary(n) };
    });
    hub = createWidgetEventHub({ collect });
    const s = frames(await handleWidgetEvents(req(), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(0);

    for (let i = 0; i < 20; i++) {
      hub.notify();
      await vi.advanceTimersByTimeAsync(40);
    } // 800 ms of events
    await vi.advanceTimersByTimeAsync(200);
    expect(collect).toHaveBeenCalledTimes(2); // connect + ONE coalesced flush
    hub.notify(); // arrives while that flush is still recomputing
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.out).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(collect).toHaveBeenCalledTimes(3);
    expect(s.out).toHaveLength(3);
    expect((s.out[2].data as { stats: { sessions_today: number } }).stats.sessions_today).toBe(3);
    await s.cancel();
  });

  it("skips a state identical to what the subscriber already has", async () => {
    const collect = vi.fn(async () => ({ ok: true as const, summary: summary(1, { generated_at: new Date().toISOString() }) }));
    hub = createWidgetEventHub({ collect });
    const s = frames(await handleWidgetEvents(req(), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(0);
    hub.notify();
    await vi.advanceTimersByTimeAsync(1000);
    expect(collect).toHaveBeenCalledTimes(2);
    expect(s.out).toHaveLength(1);
    await s.cancel();
  });

  it("gateway down → no state frame, pings continue", async () => {
    hub = createWidgetEventHub({ collect: async () => ({ ok: false, reason: "gateway_unavailable" }) });
    const s = frames(await handleWidgetEvents(req(), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(25_000);
    expect(s.out.map((f) => f.event)).toEqual(["ping"]);
    await s.cancel();
  });

  it("pings every 25 s without recomputing", async () => {
    const collect = countingCollect();
    hub = createWidgetEventHub({ collect });
    const s = frames(await handleWidgetEvents(req(), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(s.out.map((f) => f.event)).toEqual(["state", "ping", "ping"]);
    expect(s.out[1].raw).toBe("event: ping\ndata: {}\n\n");
    expect(collect).toHaveBeenCalledTimes(1);
    await s.cancel();
  });

  it("caps at 8 open streams per IP (429 before stream), other IPs unaffected", async () => {
    hub = createWidgetEventHub({ collect: countingCollect() });
    const open = [];
    for (let i = 0; i < 8; i++) {
      const res = await handleWidgetEvents(req({ ip: "1.1.1.1" }), { readToken, hub });
      expect(res.status).toBe(200);
      open.push(frames(res));
    }
    const ninth = await handleWidgetEvents(req({ ip: "1.1.1.1" }), { readToken, hub });
    expect(ninth.status).toBe(429);
    expect(await ninth.json()).toEqual({ ok: false, reason: "too_many_connections" });
    expect((await handleWidgetEvents(req({ ip: "198.51.100.22" }), { readToken, hub })).status).toBe(200);
    expect(hub.size()).toBe(9);
    // Closing one frees a slot.
    await open[0].cancel();
    expect((await handleWidgetEvents(req({ ip: "1.1.1.1" }), { readToken, hub })).status).toBe(200);
  });

  it("client abort unsubscribes and leaves no timers behind", async () => {
    hub = createWidgetEventHub({ collect: countingCollect() });
    const ac = new AbortController();
    const s = frames(await handleWidgetEvents(req({ signal: ac.signal }), { readToken, hub }));
    await vi.advanceTimersByTimeAsync(0);
    hub.notify(); // pending flush timer
    expect(hub.size()).toBe(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(s.isDone()).toBe(true);
  });
});

describe("change bus", () => {
  it("fans notify out to listeners and survives a throwing one", () => {
    const a = vi.fn();
    const offBad = onWidgetChange(() => {
      throw new Error("boom");
    });
    const offA = onWidgetChange(a);
    notifyWidgetSubscribers();
    expect(a).toHaveBeenCalledTimes(1);
    offA();
    offBad();
    notifyWidgetSubscribers();
    expect(a).toHaveBeenCalledTimes(1);
  });
});
