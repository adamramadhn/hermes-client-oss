import type { LedgerError, LedgerOverview, LedgerPushStatus, LedgerSummary } from "@/lib/ledger/types";

/**
 * State pemuatan ledger (murni). Setelah gagal, data sukses terakhir tetap
 * disimpan tetapi ditandai basi; tombol keputusan hanya aktif bila respons
 * terakhir sukses. "Tidak ada yang menunggu" hanya setelah sukses + kosong.
 */
export interface LoadState<T> {
  data: T | null;
  /** ISO waktu respons sukses terakhir (dari server). */
  lastOkAt: string | null;
  error: LedgerError | null;
  loading: boolean;
  /**
   * Jam KLIEN (ms) saat respons sukses terakhir diterima. Dipakai untuk menilai umur
   * data di layar tanpa terpengaruh selisih jam server dan HP. Opsional: state lama
   * atau buatan tes tanpa field ini jatuh ke `lastOkAt`.
   */
  receivedAt?: number | null;
}

export type LoadAction<T> =
  | { type: "start" }
  | { type: "success"; data: T; at: string; receivedAt?: number }
  | { type: "failure"; error: LedgerError };

export const initialLoad = <T>(): LoadState<T> => ({ data: null, lastOkAt: null, error: null, loading: true });

export function loadReducer<T>(state: LoadState<T>, action: LoadAction<T>): LoadState<T> {
  switch (action.type) {
    case "start":
      return state.loading ? state : { ...state, loading: true };
    case "success":
      return { data: action.data, lastOkAt: action.at, error: null, loading: false, receivedAt: action.receivedAt ?? null };
    case "failure":
      return { ...state, error: action.error, loading: false };
  }
}

export const isStale = (s: LoadState<unknown>) => s.data !== null && s.error !== null;
export const canDecide = (s: LoadState<unknown>) => s.data !== null && s.error === null;

export function showNothingWaiting(s: LoadState<LedgerOverview>): boolean {
  return s.error === null && s.data !== null && s.data.approvals.length === 0;
}

/** "21.53" + relatif ("baru saja" / "3 mnt lalu" / "2 jam lalu"). */
export function formatLastOk(iso: string | null, now: Date): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const clock = at.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  const min = Math.floor((now.getTime() - at.getTime()) / 60_000);
  const rel = min < 1 ? "baru saja" : min < 60 ? `${min} mnt lalu` : `${Math.floor(min / 60)} jam lalu`;
  return `${clock} (${rel})`;
}

export type ChipView =
  | { tone: "loading"; text: string }
  | { tone: "error"; text: string }
  | { tone: "zero" | "attention"; text: string; count: number };

/** Chip beranda/rail: angka hanya dari respons sukses; error tidak pernah jadi 0. */
export function summaryChip(s: LoadState<LedgerSummary>): ChipView {
  if (s.error) return { tone: "error", text: "Ledger tak terjangkau" };
  if (!s.data) return { tone: "loading", text: "Menunggu keputusan …" };
  const n = s.data.waiting;
  return { tone: n > 0 ? "attention" : "zero", text: `Menunggu keputusan ${n}`, count: n };
}

const PESAN_KIND: Partial<Record<LedgerError["kind"], string>> = {
  access: "Akses ditolak",
  "access-config": "Verifikasi akses tidak tersedia",
  config: "Konfigurasi server belum lengkap",
  unreachable: "Tidak terjangkau",
  timeout: "Habis waktu",
  auth: "Autentikasi ke Cairn gagal",
  forbidden: "Ditolak Cairn",
  "too-large": "Permintaan terlalu besar",
};

export function errorTitle(e: LedgerError): string {
  return PESAN_KIND[e.kind] ?? "Gagal memuat";
}

export type PushStatusView = { tone: "ok" | "down" | "unknown"; text: string };

/**
 * Data status push di layar dianggap basi setelah 2× interval polling layar
 * (LEDGER_POLL_MS = 30 dtk, lihat hooks/use-ledger): mis. HP tidur, tab di latar,
 * atau timer di-throttle. Basi tidak pernah tampil "aktif".
 */
export const PUSH_STATUS_MAX_AGE_MS = 60_000;

/**
 * Baris status pemantau push di /ledger. "down" selalu tampil sebagai peringatan
 * (pemantau yang mati diam-diam = approval terlewat). Gagal memuat status, data
 * yang basi setelah gagal, atau data yang lebih tua dari PUSH_STATUS_MAX_AGE_MS
 * tidak pernah ditampilkan sebagai "aktif".
 */
export function pushStatusView(state: LoadState<LedgerPushStatus>, now: Date): PushStatusView {
  const d = state.data;
  if (state.error || !d) {
    if (state.loading && !state.error) return { tone: "unknown", text: "Memuat status push approval…" };
    return { tone: "unknown", text: "Status push approval tak diketahui (gagal dimuat). Cek ledger secara manual." };
  }
  // "MATI" tetap merah walau datanya lama: lebih aman daripada "tak diketahui".
  if (d.status !== "ok") {
    return { tone: "down", text: `Push approval MATI: ${d.ringkas}. Approval baru tidak dikirim ke HP; cek ledger secara manual.` };
  }
  const receivedAt = state.receivedAt ?? (state.lastOkAt ? Date.parse(state.lastOkAt) : NaN);
  if (!Number.isFinite(receivedAt) || now.getTime() - receivedAt > PUSH_STATUS_MAX_AGE_MS) {
    if (state.loading) return { tone: "unknown", text: "Memuat ulang status push approval…" };
    const at = formatLastOk(Number.isFinite(receivedAt) ? new Date(receivedAt).toISOString() : null, now);
    return { tone: "unknown", text: `Status push approval basi${at ? ` (terakhir dimuat ${at})` : ""}. Cek ledger secara manual.` };
  }
  const cek = formatLastOk(d.suksesTerakhir, now);
  return { tone: "ok", text: `Push approval aktif${cek ? ` · cek ${cek}` : ""}` };
}
