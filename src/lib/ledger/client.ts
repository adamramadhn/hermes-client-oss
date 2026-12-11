import { laporSesiHabis, PESAN_SESI_HABIS, sesiHabisDariRespons, sesiHabisSetelahGagalJaringan } from "@/lib/auth/sesi-akses";
import {
  aturanDikenal,
  type CancelResult,
  type DecisionInput,
  type DecisionResult,
  type LedgerError,
  type LedgerOverview,
  type LedgerPushStatus,
  type LedgerSummary,
} from "@/lib/ledger/types";

/**
 * Klien BROWSER untuk /api/ledger/*. Tidak ada mock dan tidak ada fallback:
 * setiap kegagalan menjadi LedgerError yang ditampilkan apa adanya.
 */

export type LedgerResult<T> = { ok: true; data: T } | { ok: false; error: LedgerError };

/** Dikirim setelah keputusan tercatat agar ringkasan beranda/rail ikut segar. */
export const LEDGER_CHANGED_EVENT = "hermes:ledger-changed";

const SESI_HABIS: LedgerResult<never> = { ok: false, error: { kind: "access", pesan: PESAN_SESI_HABIS } };

async function request<T>(url: string, init: RequestInit): Promise<LedgerResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", ...init });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "AbortError" || name === "TimeoutError") {
      return { ok: false, error: { kind: "timeout", pesan: "Permintaan ke server habis waktu" } };
    }
    // Sesi Access habis sering tampak seperti offline (redirect lintas-origin gagal CORS): probe dulu.
    if (await sesiHabisSetelahGagalJaringan()) {
      laporSesiHabis();
      return SESI_HABIS;
    }
    return { ok: false, error: { kind: "unreachable", pesan: "Server tak terjangkau (offline?)" } };
  }
  // Redirect ke login Access atau 401 `kind: "access"` (middleware MG) = sesi habis, bukan galat ledger.
  // 403 `kind: "access"` (email di luar allowlist) BUKAN sesi habis: tetap galat biasa.
  if (await sesiHabisDariRespons(res)) {
    laporSesiHabis();
    return SESI_HABIS;
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, error: { kind: "upstream", pesan: `Respons server tidak terbaca (HTTP ${res.status})` } };
  }
  if (!res.ok) {
    const e = (body as { error?: Partial<LedgerError> } | null)?.error;
    const aturan = aturanDikenal(e?.aturan) ? e.aturan : undefined;
    return {
      ok: false,
      error: {
        kind: e?.kind ?? "upstream",
        pesan: typeof e?.pesan === "string" ? e.pesan : `HTTP ${res.status}`,
        ...(aturan ? { aturan } : {}),
      },
    };
  }
  return { ok: true, data: body as T };
}

export const fetchLedgerOverview = (signal?: AbortSignal) =>
  request<LedgerOverview>("/api/ledger/overview", { signal });

export const fetchLedgerSummary = (signal?: AbortSignal) =>
  request<LedgerSummary>("/api/ledger/summary", { signal });

export const fetchLedgerPushStatus = (signal?: AbortSignal) =>
  request<LedgerPushStatus>("/api/ledger/push-status", { signal });

export function postLedgerDecision(
  id: string,
  input: DecisionInput,
  idempotencyKey: string,
  signal?: AbortSignal
): Promise<LedgerResult<DecisionResult>> {
  return request<DecisionResult>(`/api/ledger/approvals/${encodeURIComponent(id)}/decide`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify(input),
    signal,
  });
}

/** Menutup task (status akhir `dibatalkan`) dengan alasan wajib. Satu Idempotency-Key per niat. */
export function postTaskCancel(
  id: string,
  alasan: string,
  idempotencyKey: string,
  signal?: AbortSignal
): Promise<LedgerResult<CancelResult>> {
  return request<CancelResult>(`/api/ledger/tasks/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ alasan }),
    signal,
  });
}

export function newIdempotencyKey(): string {
  return `hc-${crypto.randomUUID()}`;
}

export function announceLedgerChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(LEDGER_CHANGED_EVENT));
}
