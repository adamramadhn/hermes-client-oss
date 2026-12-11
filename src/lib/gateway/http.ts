/**
 * SERVER-ONLY gateway client for the Hermes gateway
 * (default http://127.0.0.1:51763).
 *
 * - REST helpers inject the credential from env (GATEWAY_TOKEN) — never
 *   hardcoded, never logged. Both accepted header shapes are sent:
 *   `X-Hermes-Session-Token` (session-token mode) and
 *   `Authorization: Bearer` (token routes / legacy).
 * - Port-discovery fallback: when the configured gateway URL refuses
 *   connections, the dashboard port is discovered from the hermes-gateway
 *   systemd unit's listening socket (`ss -tlnp` filtered by MainPID) and
 *   cached — the app survives gateway restarts that change the port.
 * - GatewayConnectionManager holds ONE JSON-RPC WebSocket to /api/ws and
 *   relays `event` notifications to SSE subscribers. Reconnects with
 *   exponential backoff; `?token=` first, `?ticket=` (minted via authed
 *   POST /api/auth/ws-ticket) as fallback.
 *
 * The browser never talks to the gateway directly — only to /api/gw/* here.
 */
import { execFile } from "node:child_process";

import { safeErrorReason, safeGatewayReason } from "@/lib/gateway/safe-reason";

import type {
  GatewayMessagesResponse,
  GatewayModelInfo,
  GatewayModelOptionsPayload,
  GatewayModelSetRequest,
  GatewayModelSetResponse,
  GatewaySessionsResponse,
} from "@/lib/gateway/types";

const DEFAULT_BASE_URL = "http://127.0.0.1:51763";

export function gatewayConfig() {
  const raw = (process.env.GATEWAY_URL || DEFAULT_BASE_URL).trim();
  const base = raw.replace(/\/+$/, "");
  const token = (process.env.GATEWAY_TOKEN || "").trim();
  return { base, token, hasToken: token.length > 0 };
}

function authHeaders(): Record<string, string> {
  const { token } = gatewayConfig();
  if (!token) return {};
  return {
    "X-Hermes-Session-Token": token,
    Authorization: `Bearer ${token}`,
  };
}

export type GwResult<T> = { ok: true; data: T } | { ok: false; status: number; reason: string };

/* ------------------------------------------------------------------ */
/* Port-discovery fallback                                             */
/* ------------------------------------------------------------------ */

function run(cmd: string, args: string[], timeoutMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout ?? ""));
    });
  });
}

export const globalStore = globalThis as typeof globalThis & {
  __hermesDiscoveredBase?: string | null;
};

/**
 * Find the dashboard port the `hermes-gateway` systemd unit listens on.
 * `ss -tlnp` lines: `LISTEN ... 127.0.0.1:PORT ... users:(("hermes",pid=N,fd=..))`.
 */
export async function discoverGatewayPort(): Promise<string | null> {
  try {
    const pid = (await run("systemctl", ["--user", "show", "hermes-gateway", "-p", "MainPID", "--value"])).trim();
    if (!pid || pid === "0") return null;
    const listing = await run("ss", ["-tlnp"]);
    for (const line of listing.split("\n")) {
      if (!line.includes(`pid=${pid},`) && !line.includes(`pid=${pid})`)) continue;
      const match =
        /\b127\.0\.0\.1:(\d+)\b/.exec(line) ??
        /\[::1\]:(\d+)/.exec(line) ??
        /(?:^|\s)\*:(\d+)/.exec(line);
      if (match) return `http://127.0.0.1:${match[1]}`;
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveBase(): Promise<string> {
  const { base } = gatewayConfig();
  if (globalStore.__hermesDiscoveredBase) return globalStore.__hermesDiscoveredBase;
  return base;
}

export async function refreshDiscoveredBase(): Promise<string | null> {
  const discovered = await discoverGatewayPort();
  globalStore.__hermesDiscoveredBase = discovered;
  return discovered;
}

/**
 * Pull the gateway's own error reason out of a non-2xx JSON body (FastAPI sends
 * `{detail: "…"}`; some routes send `{reason: "…"}`) so proxy routes surface a
 * diagnosable refusal instead of a generic `HTTP 4xx`.
 */
async function gatewayErrorReason(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown; reason?: unknown } | null;
    if (typeof data?.detail === "string" && data.detail.trim()) return safeGatewayReason(data.detail);
    if (typeof data?.reason === "string" && data.reason.trim()) return safeGatewayReason(data.reason);
  } catch {
    // HTML/plain body — keep the HTTP fallback.
  }
  return `HTTP ${response.status}`;
}

/** Fetch JSON from the gateway with the discovery fallback on connect failure. */
async function gwFetchJson<T>(path: string, timeoutMs = 10_000): Promise<GwResult<T>> {
  let base = await resolveBase();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${base}${path}`, {
        headers: { ...authHeaders(), Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return { ok: false, status: response.status, reason: await gatewayErrorReason(response) };
      }
      return { ok: true, data: (await response.json()) as T };
    } catch (error) {
      const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
      const reason = isTimeout ? "timeout" : safeErrorReason(error, "network error");
      if (attempt === 0 && !isTimeout) {
        // Connect failure: the gateway may have restarted on another port.
        globalStore.__hermesDiscoveredBase = null;
        const discovered = await refreshDiscoveredBase();
        if (discovered && discovered !== base) {
          base = discovered;
          continue;
        }
        return { ok: false, status: 0, reason };
      }
      return { ok: false, status: 0, reason };
    }
  }
  return { ok: false, status: 0, reason: "gateway unreachable" };
}

/**
 * POST JSON to the gateway (same discovery fallback as gwFetchJson). Returns
 * the parsed body on any HTTP status so callers can read FastAPI `detail`.
 */
export async function gwPostJson<T>(
  path: string,
  body: unknown,
  timeoutMs = 30_000
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; reason: string; detail?: string }> {
  let base = await resolveBase();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { ...authHeaders(), Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      let data: unknown = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok) {
        const detail = (data as { detail?: unknown } | null)?.detail;
        return {
          ok: false,
          status: response.status,
          reason: `HTTP ${response.status}`,
          detail: typeof detail === "string" ? safeGatewayReason(detail) : undefined,
        };
      }
      return { ok: true, status: response.status, data: data as T };
    } catch (error) {
      const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
      const reason = isTimeout ? "timeout" : safeErrorReason(error, "network error");
      if (attempt === 0 && !isTimeout) {
        globalStore.__hermesDiscoveredBase = null;
        const discovered = await refreshDiscoveredBase();
        if (discovered && discovered !== base) {
          base = discovered;
          continue;
        }
      }
      return { ok: false, status: 0, reason };
    }
  }
  return { ok: false, status: 0, reason: "gateway unreachable" };
}

/* ------------------------------------------------------------------ */
/* REST helpers                                                        */
/* ------------------------------------------------------------------ */

export function fetchGatewaySessions(limit = 60): Promise<GwResult<GatewaySessionsResponse>> {
  return gwFetchJson<GatewaySessionsResponse>(
    `/api/profiles/sessions?limit=${limit}&offset=0&min_messages=0&archived=exclude&order=recent&profile=all&exclude_sources=cron`
  );
}

export function fetchGatewayMessages(
  sessionId: string,
  limit = 200
): Promise<GwResult<GatewayMessagesResponse>> {
  return gwFetchJson<GatewayMessagesResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}&offset=0&order=latest`
  );
}

/* ---- Model routes (web_routers/models.py: /api/model/{info,options,set}) ---- */

/**
 * Grouped picker payload (provider rows + current model). Normal opens are a
 * gateway READ path (disk-cache catalogs, background warm-up), but a cold
 * models.dev cache can still take a while — generous timeout.
 */
export function fetchModelOptions(): Promise<GwResult<GatewayModelOptionsPayload>> {
  return gwFetchJson<GatewayModelOptionsPayload>("/api/model/options", 20_000);
}

/** Resolved metadata for the configured model (context probe bounded to 5s server-side). */
export function fetchModelInfo(): Promise<GwResult<GatewayModelInfo>> {
  return gwFetchJson<GatewayModelInfo>("/api/model/info", 15_000);
}

/**
 * Assign the main-slot model. Returns the gateway body verbatim on HTTP 2xx —
 * including `{ok:false, confirm_required:true, confirm_message}` (HTTP 200),
 * which is a question, not a transport failure. Non-2xx carries FastAPI `detail`.
 */
export function setGatewayModel(
  body: GatewayModelSetRequest
): Promise<
  | { ok: true; status: number; data: GatewayModelSetResponse }
  | { ok: false; status: number; reason: string; detail?: string }
> {
  return gwPostJson<GatewayModelSetResponse>("/api/model/set", body, 30_000);
}

/** Full-text search over message content (gateway FTS, `>>>hit<<<` snippets). */
export function searchGatewaySessions(
  q: string,
  limit = 30
): Promise<GwResult<{ results?: Record<string, unknown>[] }>> {
  return gwFetchJson<{ results?: Record<string, unknown>[] }>(
    `/api/sessions/search?q=${encodeURIComponent(q)}&limit=${limit}&exclude_sources=cron`,
    8000
  );
}

export function fetchGatewayHealth(): Promise<GwResult<{ version?: string }>> {
  // The auth verdict must come from a token-gated route (/api/health is
  // public and would report ok even without a credential). Cheap, local.
  return gwFetchJson<{ version?: string }>("/api/sessions?limit=1&archived=exclude&order=recent", 6000);
}

export type GwTicket = { ok: true; ticket: string } | { ok: false };

/** Mint a single-use WS ticket (used when `?token=` is refused, e.g. gated mode). */
export async function mintWsTicket(): Promise<GwTicket> {
  const { hasToken } = gatewayConfig();
  if (!hasToken) return { ok: false };
  try {
    const base = await resolveBase();
    const response = await fetch(`${base}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { ...authHeaders(), Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ok: false };
    const data = (await response.json()) as { ticket?: string };
    if (!data.ticket) return { ok: false };
    // Never log or expose the ticket value.
    return { ok: true, ticket: data.ticket };
  } catch {
    return { ok: false };
  }
}
