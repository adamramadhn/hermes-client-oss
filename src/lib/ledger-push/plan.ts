/**
 * Logika murni pemantau (tanpa I/O, jam disuntikkan): mudah diuji dan sama
 * hasilnya sebelum/sesudah restart karena hanya bergantung pada state tersimpan.
 */
import type { WatchConfig } from "@/lib/ledger-push/config";
import {
  byIdNumber,
  groupTag,
  newApprovalPayload,
  reminderPayload,
  summaryPayload,
  type PushKind,
  type SafePayload,
} from "@/lib/ledger-push/payload";
import type { WaitingApproval } from "@/lib/ledger-push/source";
import { emptyState, type ApprovalEntry, type PushState } from "@/lib/ledger-push/state";
import { ageLabel, inQuietHours } from "@/lib/ledger-push/time";

export interface ReconcileResult {
  state: PushState;
  /** ID yang baru terlihat siklus ini (belum pernah ada di state, atau `dibuat` berubah). */
  baru: string[];
  /** ID yang hilang dari daftar waiting (diputuskan/dibatalkan): entri dan pengingatnya dihapus. */
  selesai: string[];
}

function freshEntry(a: WaitingApproval, now: Date, awal: boolean): ApprovalEntry {
  return {
    project: a.project,
    dibuat: a.dibuat,
    ditemukan: now.toISOString(),
    awal,
    status: "antre",
    tag: null,
    percobaan: 0,
    cobaLagi: null,
    terkirim: null,
    pengingat: 0,
    pengingatTerakhir: null,
  };
}

/**
 * Menyelaraskan state dengan daftar waiting Cairn SAAT INI (dipanggil hanya setelah
 * respons sukses; bila Cairn gagal, state tidak disentuh sehingga tidak ada yang
 * hilang). `prev === null` = jalan pertama / state rusak → semua yang menunggu
 * ditandai `awal` (dikirim sebagai satu ringkasan, bukan satu per satu).
 *
 * Kunci dedupe adalah `id` + `dibuat`: ID yang dipakai ulang setelah Cairn
 * dipulihkan dari backup dianggap approval baru, bukan ditekan.
 */
export function reconcile(prev: PushState | null, waiting: readonly WaitingApproval[], now: Date): ReconcileResult {
  const base = prev ?? emptyState();
  const awal = prev === null;
  const approvals: Record<string, ApprovalEntry> = {};
  const baru: string[] = [];
  for (const a of waiting) {
    const known = base.approvals[a.id];
    if (known && known.dibuat === a.dibuat) {
      // Project tidak berubah untuk approval yang sama di Cairn; tetap ambil dari Cairn.
      approvals[a.id] = { ...known, project: a.project };
    } else {
      approvals[a.id] = freshEntry(a, now, awal);
      baru.push(a.id);
    }
  }
  const selesai = Object.keys(base.approvals).filter((id) => !(id in approvals));
  return { state: { versi: 1, approvals, kirim: [...base.kirim] }, baru, selesai };
}

// ── perencanaan kiriman ─────────────────────────────────────────────────────

export interface PlannedPush {
  kind: PushKind;
  ids: string[];
  payload: SafePayload;
}

export interface CyclePlan {
  /** State dengan niat kirim ("mengirim" + tag) yang WAJIB disimpan sebelum mengirim. */
  state: PushState;
  pushes: PlannedPush[];
  /** Approval baru yang ditunda karena batas laju (tetap "antre", tidak dibuang). */
  ditunda: number;
  /** Pengingat yang jatuh tempo tetapi ditunda (jam senyap atau batas laju). */
  pengingatDitunda: number;
}

export interface SendOutcome {
  /** Perangkat yang menerima. */
  sent: number;
  /** Subscription yang ada saat kirim (0 = belum ada perangkat). */
  total: number;
}

/** Jeda coba lagi setelah semua perangkat gagal menerima: 1, 5, 15, 30, lalu 60 menit. */
export const RETRY_BACKOFF_MS = [60_000, 300_000, 900_000, 1_800_000, 3_600_000];

type PlanConfig = Pick<WatchConfig, "rateMax" | "rateWindowMs" | "batchMax" | "reminderEveryMs" | "reminderMax" | "quiet">;

function pushFor(ids: string[], approvals: Record<string, ApprovalEntry>): PlannedPush {
  const sorted = [...ids].sort(byIdNumber);
  return sorted.length === 1
    ? { kind: "baru", ids: sorted, payload: newApprovalPayload(sorted[0], approvals[sorted[0]].project) }
    : { kind: "ringkasan", ids: sorted, payload: summaryPayload(sorted) };
}

/**
 * Urutan prioritas dalam satu siklus, semuanya memakai slot batas laju yang sama:
 * 1. Kirim ulang grup "mengirim" (proses mati di tengah kirim) dengan tag yang sama.
 * 2. Approval "antre": satu per satu bila ≤ batchMax dan muat di slot; selain itu
 *    (jalan pertama, > batchMax, atau slot kurang) satu ringkasan. Slot habis →
 *    ditunda ke siklus berikutnya, tidak dibuang.
 * 3. Pengingat (satu push gabungan), hanya di luar jam senyap. Jam senyap TIDAK
 *    pernah menahan approval baru.
 */
export function planCycle(prev: PushState, now: Date, cfg: PlanConfig): CyclePlan {
  const nowMs = now.getTime();
  const approvals: Record<string, ApprovalEntry> = {};
  for (const [id, e] of Object.entries(prev.approvals)) approvals[id] = { ...e };
  const kirim = prev.kirim.filter((t) => Date.parse(t) > nowMs - cfg.rateWindowMs).sort();
  let slots = cfg.rateMax - kirim.length;
  const pushes: PlannedPush[] = [];

  // 1. Kirim ulang per tag yang sudah tercatat.
  const resend = new Map<string, string[]>();
  for (const [id, e] of Object.entries(approvals)) {
    if (e.status === "mengirim" && e.tag) resend.set(e.tag, [...(resend.get(e.tag) ?? []), id]);
  }
  for (const [tag, ids] of [...resend].sort(([a], [b]) => a.localeCompare(b))) {
    if (slots <= 0) break;
    const sorted = ids.sort(byIdNumber);
    const payload = sorted.length === 1 && tag === groupTag(sorted) ? newApprovalPayload(sorted[0], approvals[sorted[0]].project) : { ...summaryPayload(sorted), tag };
    pushes.push({ kind: sorted.length === 1 && tag === groupTag(sorted) ? "baru" : "ringkasan", ids: sorted, payload });
    slots -= 1;
  }

  // 2. Approval yang antre (termasuk "mengirim" tanpa tag, bentuk lama yang tak mungkin terjadi → diperlakukan antre).
  const antre = Object.entries(approvals)
    .filter(([, e]) => (e.status === "antre" || (e.status === "mengirim" && !e.tag)) && (!e.cobaLagi || Date.parse(e.cobaLagi) <= nowMs))
    .map(([id]) => id)
    .sort(byIdNumber);
  let ditunda = 0;
  if (antre.length > 0) {
    if (slots <= 0) {
      ditunda = antre.length;
    } else {
      const summarize = antre.some((id) => approvals[id].awal) || antre.length > cfg.batchMax || antre.length > slots;
      const groups = summarize ? [antre] : antre.map((id) => [id]);
      for (const ids of groups) {
        const push = pushFor(ids, approvals);
        for (const id of ids) approvals[id] = { ...approvals[id], status: "mengirim", tag: push.payload.tag };
        pushes.push(push);
        slots -= 1;
      }
    }
  }

  // 3. Pengingat.
  let pengingatDitunda = 0;
  if (cfg.reminderEveryMs > 0 && cfg.reminderMax > 0) {
    const due = Object.entries(approvals)
      .filter(([, e]) => {
        if (e.status !== "terkirim" || !e.terkirim || e.pengingat >= cfg.reminderMax) return false;
        return nowMs - Date.parse(e.pengingatTerakhir ?? e.terkirim) >= cfg.reminderEveryMs;
      })
      .map(([id]) => id);
    if (due.length > 0) {
      if (inQuietHours(now, cfg.quiet) || slots <= 0) {
        pengingatDitunda = due.length;
      } else {
        const sorted = due.sort(byIdNumber);
        pushes.push({
          kind: "pengingat",
          ids: sorted,
          payload: reminderPayload(sorted.map((id) => ({ id, umur: ageLabel(approvals[id].dibuat, now) }))),
        });
        slots -= 1;
      }
    }
  }

  return { state: { versi: 1, approvals, kirim }, pushes, ditunda, pengingatDitunda };
}

/**
 * Menerapkan hasil satu kiriman. ≥1 perangkat menerima → terkirim. Belum ada
 * perangkat → tetap antre (dicoba lagi tiap siklus, tanpa menghitung percobaan).
 * Semua perangkat gagal → antre dengan backoff. Pengingat hanya dihitung bila
 * diterima.
 */
export function applyResult(prev: PushState, push: PlannedPush, outcome: SendOutcome, now: Date): PushState {
  const at = now.toISOString();
  const approvals = { ...prev.approvals };
  const delivered = outcome.sent > 0;
  for (const id of push.ids) {
    const e = approvals[id];
    if (!e) continue;
    if (push.kind === "pengingat") {
      if (delivered) approvals[id] = { ...e, pengingat: e.pengingat + 1, pengingatTerakhir: at };
    } else if (delivered) {
      approvals[id] = { ...e, status: "terkirim", terkirim: at, awal: false, percobaan: 0, cobaLagi: null };
    } else if (outcome.total === 0) {
      approvals[id] = { ...e, status: "antre", tag: null, cobaLagi: null };
    } else {
      const percobaan = e.percobaan + 1;
      const wait = RETRY_BACKOFF_MS[Math.min(percobaan, RETRY_BACKOFF_MS.length) - 1];
      approvals[id] = { ...e, status: "antre", tag: null, percobaan, cobaLagi: new Date(now.getTime() + wait).toISOString() };
    }
  }
  return { versi: 1, approvals, kirim: delivered ? [...prev.kirim, at] : [...prev.kirim] };
}
