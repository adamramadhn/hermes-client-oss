/**
 * Browser-side client for the same-origin gateway proxy (/api/gw/*).
 * The browser NEVER talks to 127.0.0.1:51763 directly.
 */
import type {
  GatewayMessagesResponse,
  GatewayModelInfo,
  GatewayModelOptionsPayload,
  GatewayModelSetConfirmRequired,
  GatewayModelSetOk,
  GatewaySessionRow,
} from "@/lib/gateway/types";
import type { WidgetSummaryInternal } from "@/lib/widget/summary";
import {
  AUTH_EXPIRED_EVENT,
  isAbort,
  laporSesiHabis,
  PESAN_SESI_HABIS,
  sesiHabisDariRespons,
  sesiHabisSetelahGagalJaringan,
} from "@/lib/auth/sesi-akses";

export { AUTH_EXPIRED_EVENT };

/** Shown verbatim as the failure reason when the Access session has expired. */
const AUTH_EXPIRED_REASON = PESAN_SESI_HABIS;

/**
 * Cloudflare Access answers an expired session with a 302 → HTML login page
 * (or a bare 401); the app middleware (MG) answers 401 `error.kind: "access"`.
 * A bare text/html body with no redirect (nginx 504, a Next error page) or a
 * 401 JSON with another `kind` is NOT an auth expiry — treating it as one made
 * the overlay loop forever on origin errors. See lib/auth/sesi-akses.ts.
 */
function isAuthExpiry(response: Response): Promise<boolean> {
  return sesiHabisDariRespons(response);
}

function noteAuthExpiry() {
  laporSesiHabis();
}

/**
 * fetch() itself threw. An expired Access session very often looks exactly
 * like this (the cross-origin redirect to the login host fails CORS), so probe
 * once before calling it a network failure: expired → the auth-expired result
 * (overlay), otherwise `fallback` (the caller's usual offline result).
 */
async function failedFetch<T extends { ok: false; reason: string }>(error: unknown, fallback: T): Promise<T | { ok: false; reason: string }> {
  if (!isAbort(error) && (await sesiHabisSetelahGagalJaringan())) return authExpiredResult();
  return fallback;
}

/** Returns the auth-expired failure when the response is the login page. */
function authExpiredResult(): { ok: false; reason: string } {
  noteAuthExpiry();
  return { ok: false, reason: AUTH_EXPIRED_REASON };
}

async function postJson<T>(
  url: string,
  body: unknown,
  signal?: AbortSignal
): Promise<GwClientResult<T>> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as { ok: boolean } & Record<string, unknown>;
    if (!data.ok) {
      return { ok: false, reason: String(data.reason ?? `HTTP ${response.status}`) };
    }
    return { ok: true, data: data as unknown as T };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

export type GwClientResult<T> = { ok: true; data: T } | { ok: false; reason: string };

export async function fetchProxySessions(signal?: AbortSignal): Promise<
  GwClientResult<{ sessions: GatewaySessionRow[] }>
> {
  try {
    const response = await fetch("/api/gw/sessions", { cache: "no-store", signal });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as
      | { ok: true; sessions: GatewaySessionRow[] }
      | { ok: false; reason: string };
    if (!data.ok) return { ok: false, reason: data.reason };
    return { ok: true, data: { sessions: data.sessions } };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

/** GET /api/gw/widget — compact summary for the /widget page (same-origin auth). */
export async function fetchProxyWidget(
  signal?: AbortSignal
): Promise<GwClientResult<WidgetSummaryInternal> & { offline?: boolean }> {
  try {
    const response = await fetch("/api/gw/widget", { cache: "no-store", signal });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as WidgetSummaryInternal | { ok: false; reason: string };
    if (!data.ok) return { ok: false, reason: data.reason };
    return { ok: true, data };
  } catch (error) {
    // fetch() itself failing (not an HTTP error) = no network path to the app.
    // AbortError dan TimeoutError (AbortSignal.timeout) bukan kegagalan jaringan: tanpa probe sesi.
    const aborted = isAbort(error);
    if (!aborted && (await sesiHabisSetelahGagalJaringan())) return authExpiredResult();
    return { ok: false, reason: aborted ? "timeout" : "network error", offline: !aborted };
  }
}

export async function fetchProxyMessages(
  sessionId: string,
  signal?: AbortSignal
): Promise<GwClientResult<GatewayMessagesResponse>> {
  try {
    const response = await fetch(
      `/api/gw/sessions/${encodeURIComponent(sessionId)}/messages`,
      { cache: "no-store", signal }
    );
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as ({ ok: true } & GatewayMessagesResponse) | { ok: false; reason: string };
    if (!data.ok) return { ok: false, reason: data.reason };
    const payload: GatewayMessagesResponse = {
      session_id: data.session_id,
      profile: data.profile,
      messages: data.messages,
      pagination: data.pagination,
    };
    return { ok: true, data: payload };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

export interface StagedAttachment {
  path: string;
  mime: string;
  name: string;
}

export function sendProxyChat(
  sessionId: string,
  text: string,
  attachments: { path: string; mime: string }[] = []
): Promise<GwClientResult<{ status: string | null }>> {
  return postJson("/api/gw/chat", {
    session_id: sessionId,
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
  });
}

/** Stage one image on the gateway (image.attach_bytes via /api/gw/attach). */
export async function uploadProxyAttachment(
  sessionId: string,
  file: File
): Promise<GwClientResult<StagedAttachment>> {
  try {
    const form = new FormData();
    form.set("session_id", sessionId);
    form.set("file", file, file.name);
    const response = await fetch("/api/gw/attach", { method: "POST", body: form });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as { ok: boolean; reason?: string } & Partial<StagedAttachment>;
    if (!data.ok || !data.path || !data.mime) {
      return { ok: false, reason: data.reason ?? `HTTP ${response.status}` };
    }
    return { ok: true, data: { path: data.path, mime: data.mime, name: data.name ?? file.name } };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

async function sendJson(url: string, method: string, body?: unknown): Promise<GwClientResult<unknown>> {
  try {
    const response = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as { ok: boolean; reason?: string };
    if (!data.ok) return { ok: false, reason: data.reason ?? `HTTP ${response.status}` };
    return { ok: true, data };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

export function renameProxySession(sessionId: string, title: string) {
  return sendJson(`/api/gw/sessions/${encodeURIComponent(sessionId)}`, "PATCH", { title });
}

export function deleteProxySession(sessionId: string) {
  return sendJson(`/api/gw/sessions/${encodeURIComponent(sessionId)}`, "DELETE");
}

export function sendTestNotification() {
  return sendJson("/api/gw/test-notify", "POST");
}

/** Tell every session list on the page to refetch (after rename/delete). */
export const SESSIONS_CHANGED_EVENT = "hermes:sessions-changed";
export function announceSessionsChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSIONS_CHANGED_EVENT));
}

/** Omit `title` to let the server generate a unique default one. */
export function createProxySession(
  title?: string,
  signal?: AbortSignal
): Promise<GwClientResult<{ session_id: string; title?: string }>> {
  return postJson("/api/gw/sessions", title === undefined ? {} : { title }, signal);
}

export interface AutoTitleResult {
  ok: boolean;
  /** New title when ok and not skipped. */
  title?: string;
  source?: "llm" | "fallback";
  skipped?: boolean;
  reason?: string;
}

/**
 * POST /api/gw/sessions/auto-title — replace the generated default title of a
 * fresh session with a short summary of its first user message. Fire-and-
 * forget from the chat view: failures are silent (the default title stays).
 */
export async function autoTitleProxySession(
  sessionId: string,
  firstMessage: string
): Promise<AutoTitleResult> {
  try {
    const response = await fetch("/api/gw/sessions/auto-title", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, text: firstMessage }),
    });
    if (await isAuthExpiry(response)) {
      authExpiredResult();
      return { ok: false };
    }
    return (await response.json()) as AutoTitleResult;
  } catch {
    return { ok: false };
  }
}

export interface ControlResult {
  ok: boolean;
  result?: unknown;
  reason?: string;
}

/** Session-control RPC via the same-origin proxy (/api/gw/control). */
export async function postControl(
  action: string,
  params: Record<string, unknown>
): Promise<GwClientResult<unknown>> {
  try {
    const response = await fetch("/api/gw/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...params }),
    });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as ControlResult;
    if (!data.ok) return { ok: false, reason: data.reason ?? `HTTP ${response.status}` };
    return { ok: true, data: data.result ?? null };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

/** Store a credential out of band (never in transcripts/logs). */
export function postVaultSecret(
  key: string,
  value: string
): Promise<GwClientResult<{ key: string }>> {
  return postJson("/api/vault", { key, value });
}

/* ---------------- Model routes (/api/gw/model/*) ---------------- */

/** GET /api/gw/model/options — grouped per-provider model lists + current model. */
export async function fetchProxyModelOptions(): Promise<
  GwClientResult<GatewayModelOptionsPayload>
> {
  try {
    const response = await fetch("/api/gw/model/options", { cache: "no-store" });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as
      | ({ ok: true } & GatewayModelOptionsPayload)
      | { ok: false; reason: string };
    if (!data.ok) return { ok: false, reason: data.reason };
    return {
      ok: true,
      data: { providers: data.providers ?? [], model: data.model ?? "", provider: data.provider ?? "" },
    };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

/** GET /api/gw/model/info — resolved metadata for the configured model. */
export async function fetchProxyModelInfo(): Promise<GwClientResult<GatewayModelInfo>> {
  try {
    const response = await fetch("/api/gw/model/info", { cache: "no-store" });
    if (await isAuthExpiry(response)) return authExpiredResult();
    const data = (await response.json()) as
      | { ok: true; info: GatewayModelInfo }
      | { ok: false; reason: string };
    if (!data.ok) return { ok: false, reason: data.reason };
    return { ok: true, data: data.info };
  } catch (error) {
    return failedFetch(error, { ok: false, reason: error instanceof Error ? error.message : "network error" });
  }
}

export type SetModelResult =
  | { kind: "ok"; data: GatewayModelSetOk }
  | { kind: "confirm_required"; message: string }
  | { kind: "error"; reason: string };

/**
 * POST /api/gw/model/set. The gateway's HTTP-200 confirm-required refusal is a
 * QUESTION (`kind: "confirm_required"`), not a failure — the caller shows the
 * message and re-posts with `confirmExpensive: true`.
 */
export async function setProxyModel(
  provider: string,
  model: string,
  confirmExpensive = false
): Promise<SetModelResult> {
  try {
    const response = await fetch("/api/gw/model/set", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "main",
        provider,
        model,
        ...(confirmExpensive ? { confirm_expensive_model: true } : {}),
      }),
    });
    if (await isAuthExpiry(response)) {
      const auth = authExpiredResult();
      return { kind: "error", reason: auth.reason };
    }
    const data = (await response.json()) as
      | GatewayModelSetOk
      | GatewayModelSetConfirmRequired
      | { ok: false; reason?: string };
    if (data.ok) return { kind: "ok", data };
    if ("confirm_required" in data && data.confirm_required) {
      return { kind: "confirm_required", message: data.confirm_message };
    }
    return { kind: "error", reason: ("reason" in data && data.reason) || `HTTP ${response.status}` };
  } catch (error) {
    if (!isAbort(error) && (await sesiHabisSetelahGagalJaringan())) {
      noteAuthExpiry();
      return { kind: "error", reason: AUTH_EXPIRED_REASON };
    }
    return {
      kind: "error",
      reason: error instanceof Error ? error.message : "network error",
    };
  }
}

export interface GatewayHealthInfo {
  ok: boolean;
  hasToken: boolean;
  version?: string | null;
  reason?: string;
}

export async function fetchProxyHealth(): Promise<GatewayHealthInfo> {
  try {
    const response = await fetch("/api/gw/health", { cache: "no-store" });
    if (await isAuthExpiry(response)) {
      noteAuthExpiry();
      return { ok: false, hasToken: true, reason: AUTH_EXPIRED_REASON };
    }
    const data = (await response.json()) as {
      ok: boolean;
      hasToken: boolean;
      version?: string | null;
      reason?: string;
    };
    return data;
  } catch {
    if (await sesiHabisSetelahGagalJaringan()) {
      noteAuthExpiry();
      return { ok: false, hasToken: true, reason: AUTH_EXPIRED_REASON };
    }
    return { ok: false, hasToken: false, reason: "proxy unreachable" };
  }
}
