/**
 * Allowlist /api/ledger/*. Proxy ini BUKAN passthrough: token owner bisa
 * requeue, membuat, dan mentransisi, tetapi layar hanya butuh hal-hal ini
 * (baca, memutuskan approval, menutup task).
 * `push-status` dijawab lokal (status pemantau push), tanpa memanggil Cairn.
 */
export type LedgerRoute =
  | { kind: "overview" }
  | { kind: "summary" }
  | { kind: "push-status" }
  | { kind: "decide"; id: string }
  | { kind: "cancel"; id: string };

export type RouteMatch = { ok: true; route: LedgerRoute } | { ok: false; status: 404 | 405 };

const APPROVAL_ID = /^APR-\d{1,12}$/;
const TASK_ID = /^T-\d{1,12}$/;

export function matchLedgerRoute(method: string, segments: readonly string[]): RouteMatch {
  const path = segments.join("/");
  if (path === "overview" || path === "summary" || path === "push-status") {
    return method === "GET" ? { ok: true, route: { kind: path } } : { ok: false, status: 405 };
  }
  if (segments.length === 3 && segments[0] === "approvals" && segments[2] === "decide" && APPROVAL_ID.test(segments[1])) {
    return method === "POST" ? { ok: true, route: { kind: "decide", id: segments[1] } } : { ok: false, status: 405 };
  }
  if (segments.length === 3 && segments[0] === "tasks" && segments[2] === "cancel" && TASK_ID.test(segments[1])) {
    return method === "POST" ? { ok: true, route: { kind: "cancel", id: segments[1] } } : { ok: false, status: 405 };
  }
  return { ok: false, status: 404 };
}

/** Idempotency-Key dari client: wajib untuk decide, karakter aman saja. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;
