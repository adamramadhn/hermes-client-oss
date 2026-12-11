import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Gateway client layer mocked: no socket, no REST.
vi.mock("@/lib/gateway/http", () => ({ fetchGatewaySessions: vi.fn() }));
vi.mock("@/lib/gateway/control", () => ({ runControl: vi.fn() }));
vi.mock("@/lib/gateway/activity-server", () => ({
  startActivityTracker: vi.fn(),
  serverDeriveStatus: vi.fn(),
  trackedSessionIds: vi.fn(() => []),
}));

import { serverDeriveStatus, trackedSessionIds } from "@/lib/gateway/activity-server";
import { runControl } from "@/lib/gateway/control";
import { fetchGatewaySessions } from "@/lib/gateway/http";
import { bearerMatches, parseBearer, readWidgetToken } from "@/lib/widget/auth";
import { parseWidgetAction, performWidgetAction } from "@/lib/widget/action";
import { collectWidgetSummary, invalidateWidgetSummary } from "@/lib/widget/collect";
import { handleWidgetAction, handleWidgetSummary } from "@/lib/widget/handlers";
import { clientIp, createRateLimiter } from "@/lib/widget/rate-limit";

// Dummy credential for tests only — never the real token file.
const TOKEN = "test-widget-token-dummy";
const readToken = async () => TOKEN;
const unlimited = () => createRateLimiter(1000, 60_000);

function req(path: string, init: { auth?: string | null; body?: unknown; ip?: string } = {}) {
  const headers = new Headers({ "x-forwarded-for": init.ip ?? "10.0.0.1" });
  if (init.auth !== null) headers.set("authorization", init.auth ?? `Bearer ${TOKEN}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`http://localhost${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers,
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  });
}

const NOW = Date.parse("2026-11-30T03:00:00Z"); // 10:00 WIB
const sec = (iso: string) => Date.parse(iso) / 1000;

function gatewayRows() {
  return {
    sessions: [
      { id: "s-old", title: "Lama", last_active: sec("2026-11-28T03:00:00Z"), preview: "SECRET user text" },
      { id: "s-run", title: "Deploy blog", last_active: sec("2026-11-30T02:50:00Z"), preview: "SECRET user text" },
      { id: "s-appr", title: "", last_active: sec("2026-11-30T02:55:00Z"), preview: "SECRET user text" },
      { id: "s-arch", title: "Arsip", last_active: sec("2026-11-30T02:58:00Z"), archived: true },
      { id: "s-yday", title: "Kemarin WIB", last_active: sec("2026-11-29T16:30:00Z") }, // 23:30 WIB 29 Nov
    ],
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.mocked(fetchGatewaySessions).mockReset();
  vi.mocked(runControl).mockReset();
  vi.mocked(serverDeriveStatus).mockReset();
  vi.mocked(trackedSessionIds).mockReturnValue([]);
  (globalThis as { __hermesWidgetSummary?: unknown }).__hermesWidgetSummary = null;
  (globalThis as { __hermesWidgetInflight?: unknown }).__hermesWidgetInflight = null;
});

describe("collect cache vs invalidation", () => {
  it("an invalidation mid-collect forces a fresh collect and the stale one never refills the cache", async () => {
    let releaseFirst: (() => void) | null = null;
    vi.mocked(fetchGatewaySessions)
      .mockImplementationOnce(async () => {
        await new Promise<void>((r) => (releaseFirst = r));
        return { ok: true, data: { sessions: [{ id: "old", title: "Lama", last_active: sec("2026-11-30T01:00:00Z") }] } } as never;
      })
      .mockResolvedValue({ ok: true, data: { sessions: [{ id: "new", title: "Baru", last_active: sec("2026-11-30T02:00:00Z") }] } } as never);
    vi.mocked(serverDeriveStatus).mockReturnValue("idle");
    vi.mocked(runControl).mockResolvedValue({ ok: true, result: { approvals: [], prompts: [] } });

    const stale = collectWidgetSummary();
    invalidateWidgetSummary();
    const fresh = await collectWidgetSummary();
    releaseFirst!();
    await stale;
    expect(fresh.ok && fresh.summary.latest[0].session_id).toBe("new");
    // Cache holds the fresh result, not the late stale one.
    const again = await collectWidgetSummary();
    expect(again.ok && again.summary.latest[0].session_id).toBe("new");
    expect(fetchGatewaySessions).toHaveBeenCalledTimes(2);
  });
});

/* ---------------- auth ---------------- */

describe("bearer auth", () => {
  it("parses only well-formed Bearer headers", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("bearer abc ")).toBe("abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Bearer")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });

  it("matches the expected token and never authorizes an empty one", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(bearerMatches("Bearer ", "")).toBe(false);
    expect(bearerMatches("Bearer anything", null)).toBe(false);
  });

  it("reads the token file per request, trimmed; missing file → null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "widget-token-"));
    const file = join(dir, "token");
    await writeFile(file, `${TOKEN}\n`, { mode: 0o600 });
    expect(await readWidgetToken(file)).toBe(TOKEN);
    expect(await readWidgetToken(join(dir, "nope"))).toBeNull();
  });

  it.each([
    ["absent", null],
    ["wrong", "Bearer nope"],
    ["wrong scheme", `Basic ${TOKEN}`],
  ])("summary 401 when bearer is %s (and never echoes the token)", async (_label, auth) => {
    const collect = vi.fn();
    const res = await handleWidgetSummary(req("/api/widget/summary", { auth }), { readToken, limiter: unlimited(), collect });
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, reason: "unauthorized" });
    expect(text).not.toContain(TOKEN);
    expect(collect).not.toHaveBeenCalled();
  });

  it("action 401 when bearer absent", async () => {
    const runner = vi.fn();
    const res = await handleWidgetAction(
      req("/api/widget/action", { auth: null, body: { action: "interrupt", session_id: "s" } }),
      { readToken, limiter: unlimited(), runControl: runner }
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, reason: "unauthorized" });
    expect(runner).not.toHaveBeenCalled();
  });

  it("401 when the token file is missing even if the client sends something", async () => {
    const res = await handleWidgetSummary(req("/api/widget/summary"), {
      readToken: async () => null,
      limiter: unlimited(),
      collect: vi.fn(),
    });
    expect(res.status).toBe(401);
  });
});

/* ---------------- summary contract ---------------- */

describe("GET /api/widget/summary contract", () => {
  it("returns the locked JSON shape from mocked gateway data", async () => {
    vi.mocked(fetchGatewaySessions).mockResolvedValue({ ok: true, data: gatewayRows() } as never);
    vi.mocked(serverDeriveStatus).mockImplementation((id) => (id === "s-run" ? "working" : "idle"));
    vi.mocked(runControl).mockImplementation(async (action, body) => {
      const id = body.session_id;
      if (action === "replay") {
        return {
          ok: true,
          result:
            id === "s-appr"
              ? { approvals: [{ prompt_id: "p-1", execution_generation: 4, command: "rm -rf build", description: "Hapus build", choices: ["once", "deny"] }] }
              : { approvals: [] },
        };
      }
      return {
        ok: true,
        result: {
          prompts: id === "s-run" ? [{ kind: "clarify", prompt_id: "c-1", execution_generation: 2, question: "Pakai staging?" }] : [],
          execution_generation: 2,
        },
      };
    });

    const res = await handleWidgetSummary(req("/api/widget/summary"), {
      readToken,
      limiter: unlimited(),
      collect: collectWidgetSummary,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      ok: true,
      generated_at: "2026-11-30T03:00:00.000Z",
      attention: [
        {
          session_id: "s-appr",
          title: "Sesi tanpa judul",
          kind: "approval",
          request_id: "p-1",
          command: "rm -rf build",
          description: "Hapus build",
        },
        {
          session_id: "s-run",
          title: "Deploy blog",
          kind: "clarify",
          request_id: null,
          command: null,
          description: "Pakai staging?",
        },
      ],
      running: [{ session_id: "s-run", title: "Deploy blog" }],
      latest: [
        { session_id: "s-appr", title: "Sesi tanpa judul", at: "2026-11-30T02:55:00.000Z" },
        { session_id: "s-run", title: "Deploy blog", at: "2026-11-30T02:50:00.000Z" },
        { session_id: "s-yday", title: "Kemarin WIB", at: "2026-11-29T16:30:00.000Z" },
        { session_id: "s-old", title: "Lama", at: "2026-11-28T03:00:00.000Z" },
      ],
      // "today" in WIB: s-appr + s-run (s-yday is 23:30 WIB yesterday; archived excluded).
      stats: { sessions_today: 2, last_active_at: "2026-11-30T02:55:00.000Z" },
    });
    // Internal fields and message content never leak.
    expect(text).not.toContain("execution_generation");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("s-arch");
  });

  it("lists an approval in the LIVE gateway shape (request_id only; generation from the snapshot)", async () => {
    vi.mocked(fetchGatewaySessions).mockResolvedValue({ ok: true, data: gatewayRows() } as never);
    vi.mocked(serverDeriveStatus).mockReturnValue("idle");
    vi.mocked(runControl).mockImplementation(async (action, body) => {
      const parked = body.session_id === "s-appr";
      if (action === "replay") {
        return {
          ok: true,
          result: parked
            ? { approvals: [{ request_id: "r-9", command: "python3 -c x", description: "script execution", choices: ["once", "deny"], allow_permanent: false }] }
            : { approvals: [] },
        };
      }
      return {
        ok: true,
        result: {
          prompts: parked
            ? [{ kind: "approval", prompt_id: "r-9", execution_generation: 2, command: "python3 -c x", description: "script execution", choices: ["once", "deny"], timeout_s: 300 }]
            : [],
          execution_generation: 2,
        },
      };
    });
    const result = await collectWidgetSummary();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.attention).toEqual([
      {
        session_id: "s-appr",
        title: "Sesi tanpa judul",
        kind: "approval",
        request_id: "r-9",
        command: "python3 -c x",
        description: "script execution",
        execution_generation: 2,
        prompt_id: "r-9",
      },
    ]);
  });

  it("caps attention / running / latest at 5", async () => {
    const sessions = Array.from({ length: 9 }, (_, i) => ({
      id: `s${i}`,
      title: `Sesi ${i}`,
      last_active: sec("2026-11-30T02:00:00Z") + i,
    }));
    vi.mocked(fetchGatewaySessions).mockResolvedValue({ ok: true, data: { sessions } } as never);
    vi.mocked(serverDeriveStatus).mockReturnValue("working");
    vi.mocked(trackedSessionIds).mockReturnValue(sessions.map((s) => s.id));
    vi.mocked(runControl).mockImplementation(async (action, body) =>
      action === "replay"
        ? { ok: true, result: { approvals: [{ prompt_id: `p-${body.session_id}`, execution_generation: 1 }] } }
        : { ok: true, result: { prompts: [], execution_generation: 1 } }
    );
    const result = await collectWidgetSummary();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary.attention).toHaveLength(5);
    expect(result.summary.attention[0].session_id).toBe("s8"); // newest first
    expect(result.summary.running).toHaveLength(5);
    expect(result.summary.latest).toHaveLength(5);
  });

  it("503 gateway_unavailable when the gateway REST is unreachable", async () => {
    vi.mocked(fetchGatewaySessions).mockResolvedValue({ ok: false, status: 0, reason: "gateway unreachable" });
    const res = await handleWidgetSummary(req("/api/widget/summary"), { readToken, limiter: unlimited(), collect: collectWidgetSummary });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, reason: "gateway_unavailable" });
  });

  it("503 when REST answers but every control RPC fails (dead socket)", async () => {
    vi.mocked(fetchGatewaySessions).mockResolvedValue({ ok: true, data: gatewayRows() } as never);
    vi.mocked(serverDeriveStatus).mockReturnValue("idle");
    vi.mocked(runControl).mockResolvedValue({ ok: false, kind: "gateway", reason: "gateway not connected" });
    const res = await handleWidgetSummary(req("/api/widget/summary"), { readToken, limiter: unlimited(), collect: collectWidgetSummary });
    expect(res.status).toBe(503);
  });
});

/* ---------------- action ---------------- */

describe("action body validation + allowlist", () => {
  it.each([
    [null, "invalid_body"],
    [[], "invalid_body"],
    [{}, "missing_action"],
    [{ action: "clarify", session_id: "s" }, "unsupported_action"],
    [{ action: "steer", session_id: "s" }, "unsupported_action"],
    [{ action: "replay", session_id: "s" }, "unsupported_action"],
    [{ action: "approve" }, "missing_session_id"],
    [{ action: "approve", session_id: "s" }, "missing_request_id"],
    [{ action: "deny", session_id: "s", request_id: "" }, "missing_request_id"],
    [{ action: "interrupt", session_id: 5 }, "missing_session_id"],
  ])("%j → %s", (body, reason) => {
    expect(parseWidgetAction(body)).toEqual({ ok: false, reason });
  });

  it("accepts the three allowed shapes", () => {
    expect(parseWidgetAction({ action: "approve", session_id: "s", request_id: "p" })).toEqual({
      ok: true,
      value: { action: "approve", session_id: "s", request_id: "p" },
    });
    expect(parseWidgetAction({ action: "interrupt", session_id: "s", request_id: "ignored" })).toEqual({
      ok: true,
      value: { action: "interrupt", session_id: "s" },
    });
  });

  it("400 through the handler for invalid JSON / bad body, runner untouched", async () => {
    const runner = vi.fn();
    const deps = { readToken, limiter: unlimited(), runControl: runner };
    const bad = await handleWidgetAction(req("/api/widget/action", { body: "{nope" }), deps);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, reason: "invalid_json" });
    const steer = await handleWidgetAction(req("/api/widget/action", { body: { action: "steer", session_id: "s" } }), deps);
    expect(steer.status).toBe(400);
    expect(await steer.json()).toEqual({ ok: false, reason: "unsupported_action" });
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("action mapping onto control verbs", () => {
  const replay = { ok: true as const, result: { approvals: [{ prompt_id: "p-1", execution_generation: 7, command: "ls" }] } };

  it("approve → replay then approve{choice:once} with the pending generation", async () => {
    const run = vi.fn().mockResolvedValueOnce(replay).mockResolvedValueOnce({ ok: true, result: null });
    const onDone = vi.fn();
    const res = await handleWidgetAction(
      req("/api/widget/action", { body: { action: "approve", session_id: "s1", request_id: "p-1" } }),
      { readToken, limiter: unlimited(), runControl: run, onDone }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(run.mock.calls).toEqual([
      ["replay", { session_id: "s1" }],
      ["approve", { session_id: "s1", execution_generation: 7, prompt_id: "p-1", choice: "once" }],
    ]);
    expect(onDone).toHaveBeenCalled();
  });

  it("deny → choice deny", async () => {
    const run = vi.fn().mockResolvedValueOnce(replay).mockResolvedValueOnce({ ok: true, result: null });
    expect(await performWidgetAction({ action: "deny", session_id: "s1", request_id: "p-1" }, run)).toEqual({ ok: true });
    expect(run.mock.calls[1][1]).toMatchObject({ choice: "deny" });
  });

  it("interrupt → prompts (generation) then interrupt", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, result: { prompts: [], execution_generation: 3 } })
      .mockResolvedValueOnce({ ok: true, result: null });
    expect(await performWidgetAction({ action: "interrupt", session_id: "s1" }, run)).toEqual({ ok: true });
    expect(run.mock.calls).toEqual([
      ["prompts", { session_id: "s1" }],
      ["interrupt", { session_id: "s1", execution_generation: 3 }],
    ]);
  });

  it("gateway refusal → 503 with the gateway's reason", async () => {
    const run = vi.fn().mockResolvedValueOnce(replay).mockResolvedValueOnce({ ok: false, reason: "stale_generation" });
    const res = await handleWidgetAction(
      req("/api/widget/action", { body: { action: "approve", session_id: "s1", request_id: "p-1" } }),
      { readToken, limiter: unlimited(), runControl: run }
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, reason: "stale_generation" });
  });

  it("live gateway replay shape (request_id, no generation) → generation from the resume snapshot", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, result: { approvals: [{ request_id: "r-1", command: "ls", choices: ["once", "deny"] }] } })
      .mockResolvedValueOnce({
        ok: true,
        result: { prompts: [{ kind: "approval", prompt_id: "r-1", execution_generation: 5 }], execution_generation: 5 },
      })
      .mockResolvedValueOnce({ ok: true, result: null });
    expect(await performWidgetAction({ action: "deny", session_id: "s1", request_id: "r-1" }, run)).toEqual({ ok: true });
    expect(run.mock.calls).toEqual([
      ["replay", { session_id: "s1" }],
      ["prompts", { session_id: "s1" }],
      ["approve", { session_id: "s1", execution_generation: 5, prompt_id: "r-1", choice: "deny" }],
    ]);
  });

  it("unknown / already-settled request_id → approval_not_found, no approve sent", async () => {
    const run = vi.fn().mockResolvedValueOnce({ ok: true, result: { approvals: [] } });
    expect(await performWidgetAction({ action: "approve", session_id: "s1", request_id: "gone" }, run)).toEqual({
      ok: false,
      status: 409,
      reason: "approval_not_found",
    });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

/* ---------------- rate limit ---------------- */

describe("rate limit", () => {
  it("allows 60 per window per key, then blocks, then resets", () => {
    const limiter = createRateLimiter(60, 60_000);
    for (let i = 0; i < 60; i++) expect(limiter.hit("1.1.1.1", 1000 + i)).toBe(true);
    expect(limiter.hit("1.1.1.1", 2000)).toBe(false);
    expect(limiter.hit("198.51.100.22", 2000)).toBe(true); // per IP
    expect(limiter.hit("1.1.1.1", 61_000)).toBe(true); // new window
  });

  it("sweeps expired buckets", () => {
    const limiter = createRateLimiter(1, 1000);
    limiter.hit("a", 0);
    limiter.hit("b", 0);
    limiter.hit("c", 5000);
    expect(limiter.size()).toBe(1);
  });

  it("picks the client IP from proxy headers", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "cf-connecting-ip": "8.8.8.8", "x-forwarded-for": "9.9.9.9" }))).toBe("8.8.8.8");
    expect(clientIp(new Headers())).toBe("unknown");
  });

  it("429 rate_limited before auth is even checked", async () => {
    const limiter = createRateLimiter(2, 60_000);
    const token = vi.fn(readToken);
    const deps = { readToken: token, limiter, collect: vi.fn().mockResolvedValue({ ok: false, reason: "gateway_unavailable" }) };
    await handleWidgetSummary(req("/api/widget/summary"), deps);
    await handleWidgetSummary(req("/api/widget/summary"), deps);
    const res = await handleWidgetSummary(req("/api/widget/summary"), deps);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, reason: "rate_limited" });
    expect(token).toHaveBeenCalledTimes(2);
  });
});
