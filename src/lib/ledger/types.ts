/**
 * Subset kontrak REST Cairn (seneschal packages/cairn/src/domain/types.ts)
 * yang dipakai layar /ledger. Hanya bentuk data; tanpa logika.
 */

/** `dibatalkan` = status akhir Cairn skema 4 (task ditutup tanpa dikerjakan, alasan wajib). */
export type StatusTask = "spec" | "desain" | "kontrak" | "build" | "review" | "merged" | "blocked" | "dibatalkan";
export type JenisApproval = "spec" | "kontrak" | "sensitif" | "tunda";
export type StatusApproval = "waiting" | "decided" | "dibatalkan";
export type Keputusan = "setuju" | "tolak";
export type Gerbang = "task" | "rilis";
export type StatusPending = "open" | "resolved";
export type StatusQueue = "waiting" | "ready" | "ci" | "merged" | "halted";
/** Peran token pembuat approval (Cairn MC2); null = approval sebelum migrasi ("tak diketahui"). */
export type PeranPembuat = "owner" | "system" | "agent" | null;

export interface CairnProject {
  id: string;
  nama: string;
  tujuan: string;
  repo: string | null;
}

export interface CairnTask {
  id: string;
  project: string;
  judul: string;
  repo: string;
  status: StatusTask;
  alasan_blocked: string[];
  depends_on: string[];
  /** Task induk (Cairn MC1); absen pada Cairn lama. */
  induk?: string | null;
  /** Warisan approval induk dicabut permanen (task mundur). */
  warisan_dicabut?: boolean;
  /** Alasan pembatalan (Cairn skema 4); terisi ⇔ status `dibatalkan`. Absen pada Cairn lama. */
  alasan_dibatalkan?: string | null;
  /** Waktu perubahan terakhir (ISO); untuk task dibatalkan = waktu pembatalan. */
  diperbarui?: string;
}

export interface CairnPending {
  id: string;
  project: string;
  task_asal: string;
  judul: string;
  alasan: string;
  blocking_for: string;
  status: StatusPending;
  waivers: Gerbang[];
  dibuat: string;
}

export interface CairnApproval {
  id: string;
  project: string;
  task: string | null;
  jenis: JenisApproval;
  kartu: unknown;
  status: StatusApproval;
  keputusan: Keputusan | null;
  catatan: string | null;
  pending: string | null;
  gerbang: Gerbang | null;
  dibuat: string;
  /** Diisi Cairn saat diputuskan (dari X-Cairn-Actor pemutus). */
  diputuskan?: string | null;
  diputuskan_oleh?: string | null;
  /**
   * Sidik state approval (16 heks), dihitung server Cairn. Dikirim balik saat
   * memutuskan agar keputusan hanya berlaku untuk keadaan yang dilihat pemutus.
   * Absen pada Cairn lama (sebelum fitur versi).
   */
  versi?: string;
  /** ID approval lebih baru untuk kunci yang sama; terisi = approval ini sudah tidak berlaku. */
  digantikan_oleh?: string | null;
  /** Peran token pembuat (MC2, immutable). Absen pada Cairn lama; null = sebelum migrasi. */
  dibuat_peran?: PeranPembuat;
  /**
   * Snapshot anak approval kontrak (MC1), diisi Cairn dalam transaksi pembuatan:
   * keanggotaan di sini = pewarisan. Null/absen = tanpa snapshot. BELUM divalidasi:
   * lihat kartu-seneschal.ts.
   */
  anak?: unknown;
}

export interface CairnQueueItem {
  task: string;
  project: string;
  repo: string;
  branch: string;
  base: string;
  status: StatusQueue;
  halted_by: string | null;
  alasan: string | null;
  depends_on: string[];
  urutan: number;
}

export interface CairnDigest {
  project: string;
  nama: string;
  digest: string;
  dihitung: string;
}

/** Jenis kegagalan yang dilihat client. Pesan tidak pernah memuat token. */
export type LedgerErrorKind =
  | "access" // JWT tidak ada / tidak valid (401) atau email di luar LEDGER_OWNER_EMAILS (403)
  | "access-config" // proxy belum dikonfigurasi atau JWKS tak bisa diverifikasi (503)
  | "config" // CAIRN_TOKEN_OWNER / CAIRN_URL belum di-set
  | "unreachable"
  | "timeout"
  | "auth" // Cairn menolak token owner (401)
  | "forbidden" // Cairn 403
  | "notfound"
  | "conflict"
  | "validation"
  | "too-large" // body POST melebihi batas (413)
  | "upstream"; // respons Cairn lain / tak terduga

/**
 * Alasan rinci 409/422 pada keputusan, dari `error.detail.aturan` Cairn. Hanya nilai
 * dalam daftar ini yang diteruskan ke client; selain itu dibuang.
 */
export const ATURAN_KEPUTUSAN = ["versi_basi", "digantikan", "bukan_waiting", "versi_wajib"] as const;
export type AturanKeputusan = (typeof ATURAN_KEPUTUSAN)[number];

/** Alasan rinci 409 pada pembatalan task (Cairn `POST /ledger/tasks/{id}/cancel`). */
export const ATURAN_TASK = ["task_dibatalkan", "sudah_merged", "anak_aktif", "dependen_aktif", "antrean_ci"] as const;
export type AturanTask = (typeof ATURAN_TASK)[number];

/** Semua `aturan` yang diteruskan proxy ke client; selain ini dibuang. */
export const ATURAN_DIKENAL: readonly string[] = [...ATURAN_KEPUTUSAN, ...ATURAN_TASK];
export const aturanDikenal = (x: unknown): x is AturanKeputusan | AturanTask =>
  typeof x === "string" && ATURAN_DIKENAL.includes(x);

/**
 * Pesan untuk 422 `versi_wajib`: penyebab praktisnya JS lama ter-cache di perangkat
 * (tidak mengirim `versi`). Proxy menimpa pesan Cairn dengan teks ini, jadi bundle
 * lama pun menampilkan petunjuk yang benar; bundle baru menambah tombol muat ulang.
 */
export const PESAN_VERSI_WAJIB = "Aplikasi perlu dimuat ulang: versi aplikasi di perangkat ini sudah lama. Muat ulang halaman, lalu putuskan lagi.";

export interface LedgerError {
  kind: LedgerErrorKind;
  pesan: string;
  /** Alasan rinci bila Cairn / proxy menyebutnya (lihat ATURAN_KEPUTUSAN, ATURAN_TASK). */
  aturan?: AturanKeputusan | AturanTask;
}

export type Section<T> = { ok: true; data: T } | { ok: false; error: LedgerError };

/** Respons GET /api/ledger/overview. */
export interface LedgerOverview {
  fetchedAt: string;
  projects: CairnProject[];
  tasks: CairnTask[];
  approvals: CairnApproval[];
  /** Digest live per project yang punya approval menunggu. */
  digests: Record<string, Section<CairnDigest>>;
  pending: Section<CairnPending[]>;
  queue: Section<CairnQueueItem[]>;
}

/** Respons GET /api/ledger/summary. */
export interface LedgerSummary {
  fetchedAt: string;
  waiting: number;
}

export interface DecisionInput {
  keputusan: Keputusan;
  catatan?: string;
  /** `versi` kartu yang dilihat pemutus; dihilangkan bila kartu tak punya versi (Cairn lama). */
  versi?: string;
}

/** Respons POST /api/ledger/approvals/{id}/decide. */
export interface DecisionResult {
  approval: CairnApproval;
  /** True bila keputusan identik sudah tercatat OLEH ACTOR YANG SAMA (ketukan ganda / kirim ulang). */
  replayed: boolean;
}

/** Respons POST /api/ledger/tasks/{id}/cancel. */
export interface CancelResult {
  task: CairnTask;
  /** True bila task sudah dibatalkan dengan alasan yang sama (ketukan ganda / kirim ulang). */
  replayed: boolean;
}

/**
 * Respons GET /api/ledger/push-status: status pemantau push approval. Detail
 * hanya untuk owner di /ledger; /api/gw/health hanya mendapat "ok" | "down".
 */
export interface LedgerPushStatus {
  fetchedAt: string;
  status: "ok" | "down";
  /** Kalimat pendek, mis. "aktif" atau "nonaktif: CAIRN_TOKEN_WATCH belum di-set". Tanpa nilai rahasia. */
  ringkas: string;
  /** Waktu cek Cairn terakhir yang sukses (ISO), atau null. */
  suksesTerakhir: string | null;
  /** Approval menunggu saat cek sukses terakhir, atau null. */
  menunggu: number | null;
}
