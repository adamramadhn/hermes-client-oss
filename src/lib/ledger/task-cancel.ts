import type { CairnClient } from "@/lib/ledger/upstream";
import type { CairnTask, CancelResult, LedgerError } from "@/lib/ledger/types";

/**
 * Menutup task Cairn (status akhir `dibatalkan`, Cairn skema 4). Aturan alasan SAMA dengan Cairn
 * (`skemaBatalTask`): wajib, ≤ 500 karakter sesudah trim, satu baris tanpa karakter kontrol (C0/C1
 * termasuk baris baru/tab), pemisah baris/paragraf Unicode, atau kontrol arah bidi. Dipakai dialog
 * (cek sebelum kirim) dan proxy (cek ulang di server).
 */

export const MAKS_ALASAN_BATAL = 500;
const KONTROL = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

export type HasilAlasan = { ok: true; alasan: string } | { ok: false; pesan: string };

export function validasiAlasan(x: unknown): HasilAlasan {
  if (typeof x !== "string") return { ok: false, pesan: "alasan harus teks" };
  const alasan = x.trim();
  if (!alasan) return { ok: false, pesan: "alasan wajib diisi" };
  if (alasan.length > MAKS_ALASAN_BATAL) return { ok: false, pesan: `alasan maksimal ${MAKS_ALASAN_BATAL} karakter` };
  if (KONTROL.test(alasan)) return { ok: false, pesan: "alasan harus satu baris tanpa karakter kontrol" };
  return { ok: true, alasan };
}

/** Task yang boleh ditutup dari layar: belum berstatus akhir dan statusnya dikenal. */
const BISA_DITUTUP = new Set(["spec", "desain", "kontrak", "build", "review", "blocked"]);
export const bisaDitutup = (t: Pick<CairnTask, "status">) => BISA_DITUTUP.has(t.status);

type Result<T> = { ok: true; data: T } | { ok: false; error: LedgerError };

const konflik = (pesan: string, aturan: "task_dibatalkan" | "sudah_merged"): Result<never> => ({
  ok: false,
  error: { kind: "conflict", pesan, aturan },
});

const sudahDibatalkan = (t: CairnTask, alasan: string) => t.status === "dibatalkan" && t.alasan_dibatalkan === alasan;

/**
 * Proxy `POST /ledger/tasks/{id}/cancel` (token owner, Idempotency-Key diteruskan). Pola sama dengan
 * `decideApproval`: baca dulu; task sudah dibatalkan dengan alasan sama → `replayed` (ketukan ganda,
 * dialog dibuka ulang); dibatalkan dengan alasan lain / merged → 409 tanpa memanggil cancel. 409 dari
 * Cairn (anak/dependen aktif, antrean ci) diteruskan dengan `aturan` + pesan Cairn (memuat ID task
 * penghalang). Cairn lama tanpa rute cancel (404) → pesan yang menjelaskan perlu Cairn skema 4.
 */
export async function cancelTask(client: CairnClient, id: string, body: unknown, idempotencyKey: string): Promise<Result<CancelResult>> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: { kind: "validation", pesan: "body harus objek JSON" } };
  const v = validasiAlasan((body as Record<string, unknown>).alasan);
  if (!v.ok) return { ok: false, error: { kind: "validation", pesan: v.pesan } };
  const path = `/ledger/tasks/${encodeURIComponent(id)}`;

  const current = await client.get<CairnTask>(path);
  if (!current.ok) return current;
  const t = current.data;
  if (!t || typeof t !== "object" || t.id !== id) return { ok: false, error: { kind: "upstream", pesan: "bentuk respons Cairn tak dikenal" } };
  if (t.status === "dibatalkan") {
    if (sudahDibatalkan(t, v.alasan)) return { ok: true, data: { task: t, replayed: true } };
    return konflik(`${id} sudah dibatalkan dengan alasan lain`, "task_dibatalkan");
  }
  if (t.status === "merged") return konflik(`${id} sudah merged; tidak bisa ditutup`, "sudah_merged");

  const res = await client.post<CairnTask>(`${path}/cancel`, { alasan: v.alasan }, { idempotencyKey });
  if (res.ok) {
    if (!res.data || res.data.id !== id || res.data.status !== "dibatalkan") {
      return { ok: false, error: { kind: "upstream", pesan: "bentuk respons Cairn tak dikenal" } };
    }
    return { ok: true, data: { task: res.data, replayed: false } };
  }
  if (res.error.kind === "notfound") {
    return { ok: false, error: { kind: "notfound", pesan: "Cairn belum mendukung penutupan task (perlu Cairn skema 4)" } };
  }
  if (res.error.kind === "conflict") {
    const again = await client.get<CairnTask>(path);
    if (again.ok && again.data && sudahDibatalkan(again.data, v.alasan)) return { ok: true, data: { task: again.data, replayed: true } };
  }
  return res;
}
