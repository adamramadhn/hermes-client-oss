import { postTaskCancel, type LedgerResult } from "@/lib/ledger/client";
import { validasiAlasan } from "@/lib/ledger/task-cancel";
import type { CancelResult, LedgerError } from "@/lib/ledger/types";

/**
 * Alur kirim "Tutup task" dari dialog (murni, diuji). Alasan divalidasi dulu (aturan sama dengan Cairn);
 * 409 TIDAK dicoba ulang: dialog ditutup, data dimuat ulang, pesan Cairn (mis. anak/dependen aktif yang
 * harus ditutup dulu) ditampilkan.
 */

export type CancelOutcome =
  | { kind: "done"; result: CancelResult }
  | { kind: "reload"; pesan: string }
  | { kind: "error"; pesan: string };

const PESAN_ATURAN: Partial<Record<NonNullable<LedgerError["aturan"]>, string>> = {
  anak_aktif: "Task ini masih punya anak aktif; tutup anaknya dulu.",
  dependen_aktif: "Task lain yang masih aktif bergantung pada task ini; tutup task itu dulu.",
  antrean_ci: "Task ini sedang diproses CI di antrean merge; tunggu atau hentikan antreannya dulu.",
  sudah_merged: "Task ini sudah merged.",
  task_dibatalkan: "Task ini sudah ditutup.",
};

export function cancelConflictNotice(e: LedgerError): string {
  const umum = e.aturan ? PESAN_ATURAN[e.aturan] : undefined;
  return [umum, e.pesan].filter(Boolean).join(" ").trim();
}

export async function submitCancel(
  task: string,
  alasan: string,
  idempotencyKey: string,
  post: (id: string, alasan: string, key: string) => Promise<LedgerResult<CancelResult>> = postTaskCancel
): Promise<CancelOutcome> {
  const v = validasiAlasan(alasan);
  if (!v.ok) return { kind: "error", pesan: v.pesan };
  const result = await post(task, v.alasan, idempotencyKey);
  if (result.ok) return { kind: "done", result: result.data };
  if (result.error.kind === "conflict") return { kind: "reload", pesan: cancelConflictNotice(result.error) };
  return { kind: "error", pesan: result.error.pesan };
}
