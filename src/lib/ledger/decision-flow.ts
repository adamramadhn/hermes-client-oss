import { postLedgerDecision, type LedgerResult } from "@/lib/ledger/client";
import type { ApprovalCard } from "@/lib/ledger/card";
import { PESAN_VERSI_WAJIB, type DecisionInput, type DecisionResult, type Keputusan, type LedgerError } from "@/lib/ledger/types";

/**
 * Alur kirim keputusan dari dialog, dipisah dari React agar bisa diuji.
 * Aturan: `versi` kartu ikut terkirim bila ada; konflik (409) TIDAK dicoba ulang
 * otomatis, hanya memicu muat ulang data dan pesan jelas.
 */

export function buildDecisionInput(card: Pick<ApprovalCard, "versi">, keputusan: Keputusan, catatan: string): DecisionInput {
  const note = catatan.trim();
  return { keputusan, ...(note ? { catatan: note } : {}), ...(card.versi ? { versi: card.versi } : {}) };
}

/** 409 pada keputusan = data basi (versi_basi / digantikan / bukan_waiting / konflik Cairn lama). */
export const isStaleConflict = (e: LedgerError) => e.kind === "conflict";

/**
 * 422 `versi_wajib`: Cairn mewajibkan `versi` tetapi request tidak membawanya — praktis
 * selalu berarti bundle/kartu lama. Obatnya memuat ulang aplikasi, bukan mencoba lagi.
 */
export const needsAppReload = (e: LedgerError) => e.aturan === "versi_wajib";

export function conflictNotice(e: LedgerError): string {
  return `Data berubah — dimuat ulang. ${e.pesan}`.trim();
}

export type DecisionOutcome =
  | { kind: "done"; result: DecisionResult }
  | { kind: "reload"; pesan: string }
  /** Aplikasi perlu dimuat ulang (422 versi_wajib). Tidak ada retry otomatis. */
  | { kind: "app-reload"; pesan: string }
  | { kind: "error"; pesan: string };

export async function submitDecision(
  card: Pick<ApprovalCard, "id" | "versi">,
  keputusan: Keputusan,
  catatan: string,
  idempotencyKey: string,
  post: (id: string, input: DecisionInput, key: string) => Promise<LedgerResult<DecisionResult>> = postLedgerDecision
): Promise<DecisionOutcome> {
  const result = await post(card.id, buildDecisionInput(card, keputusan, catatan), idempotencyKey);
  if (result.ok) return { kind: "done", result: result.data };
  if (isStaleConflict(result.error)) return { kind: "reload", pesan: conflictNotice(result.error) };
  if (needsAppReload(result.error)) return { kind: "app-reload", pesan: PESAN_VERSI_WAJIB };
  return { kind: "error", pesan: result.error.pesan };
}
