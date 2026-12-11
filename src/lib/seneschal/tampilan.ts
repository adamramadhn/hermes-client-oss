import { tampil } from "@/lib/ledger/escape";
import { MAKS_PUTARAN, RE_KODE, RE_REPO, SLOT, type OpKendali, type StatusPwa, type TargetHenti, type TugasPwa } from "@/lib/seneschal/kontrak";

/** Logika tampilan /seneschal (murni, diuji). Semua teks dari data di-escape (`tampil`, seperti ledger). */

export type Nada = "ok" | "perhatian" | "bahaya" | "netral";

export const LABEL_SEBAB: Record<NonNullable<StatusPwa["jeda"]["sebab"]>, { teks: string; nada: Nada }> = {
  DIJEDA: { teks: "dijeda pemilik", nada: "perhatian" },
  BELUM_ADA: { teks: "belum pernah dijalankan (instalasi baru)", nada: "perhatian" },
  TAK_TERBACA: { teks: "status jeda tak terbaca — dianggap terjeda", nada: "bahaya" },
  TAK_DIKENAL: { teks: "status jeda tak dikenal — dianggap terjeda", nada: "bahaya" },
};

export const LABEL_STATUS_TUGAS: Record<TugasPwa["status"], string> = {
  antre: "Antre",
  berjalan: "Berjalan",
  menunggu_ci: "Menunggu CI",
  menunggu_review: "Menunggu review",
  menunggu_pemilik: "Menunggu pemilik",
  di_antrean_merge: "Di antrean merge",
  selesai: "Selesai",
  berhenti: "Berhenti",
};

export const LABEL_TARGET: Record<TargetHenti, string> = {
  p1: "slot p1 (pekerja)",
  p2: "slot p2 (pekerja)",
  rev: "slot rev (reviewer)",
  plan: "slot plan (perencana)",
  semua: "SEMUA sesi (jeda dulu, lalu hentikan)",
};

export interface RingkasStatus {
  jeda: { teks: string; nada: Nada };
  harian: { teks: string; nada: Nada };
  slot: { slot: string; jenis: string; sesi: string; terisi: boolean }[];
  anomali: boolean;
  waktu: string;
}

const jam = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "?" : d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

export function ringkasStatus(s: StatusPwa): RingkasStatus {
  const jeda = s.jeda.terjeda && s.jeda.sebab
    ? { teks: `Terjeda: ${LABEL_SEBAB[s.jeda.sebab].teks}`, nada: LABEL_SEBAB[s.jeda.sebab].nada }
    : { teks: "Berjalan (tidak terjeda)", nada: "ok" as Nada };
  const harian =
    s.harian.alasan === "BATAS_HARIAN_HABIS"
      ? { teks: `Batas harian habis (0 dari ${s.harian.maks})`, nada: "perhatian" as Nada }
      : s.harian.alasan === "BATAS_HARIAN_RUSAK"
        ? { teks: "Penghitung harian rusak — tidak ada sesi baru", nada: "bahaya" as Nada }
        : { teks: `Sisa harian ${s.harian.sisa} dari ${s.harian.maks}`, nada: "netral" as Nada };
  return {
    jeda,
    harian,
    slot: s.slot.map((e) => ({
      slot: e.slot,
      jenis: e.jenis,
      sesi: e.sesi === null ? "kosong" : tampil(e.sesi.slice(0, 12)),
      terisi: e.sesi !== null,
    })),
    anomali: s.anomaliSlot,
    waktu: jam(s.waktu),
  };
}

/**
 * Penjelasan kode status tetap daemon (seneschal `daemon/fase.ts`, `galat.ts`, `antrean/ci.ts`). Hanya
 * kode yang dikenal di sini yang diberi teks; kode lain tampil apa adanya (sudah berbentuk kode tetap,
 * RE_KODE) dengan keterangan "kode tak dikenal". Tidak ada teks dari daemon yang dijadikan kalimat.
 */
export const PETA_KODE: Readonly<Record<string, string>> = {
  // Sesi agent (runner)
  KELUAR_NON_NOL: "sesi agent keluar dengan galat",
  BATAS_WAKTU: "sesi melewati batas waktu",
  TANPA_HASIL: "sesi selesai tanpa hasil akhir",
  HASIL_GAGAL: "sesi melaporkan gagal",
  HASIL_GANDA: "sesi mengirim hasil ganda",
  STREAM_TERPOTONG: "keluaran sesi terpotong",
  SESI_TIDAK_COCOK: "id sesi tidak cocok",
  SPAWN_GAGAL: "sesi gagal dimulai",
  BATAS_LAJU: "kena batas laju langganan; dicoba lagi nanti",
  DIBATALKAN: "sesi dibatalkan (henti paksa)",
  DIJEDA: "penjadwal dijeda sebelum sesi mulai",
  KRITERIA_TERPOTONG: "kriteria penerimaan tak muat di brief reviewer",
  GALAT_INTERNAL: "galat internal daemon",
  // Git/GitHub
  GIT_GAGAL: "operasi git gagal",
  PUSH_GAGAL: "push ke GitHub gagal",
  GH_GAGAL: "panggilan GitHub gagal",
  PR_TANPA_PERUBAHAN: "PR tanpa perubahan",
  PR_SUDAH_MERGED: "PR sudah di-merge",
  // Alur §3
  PUTARAN_HABIS: `batas ${MAKS_PUTARAN} putaran perbaikan habis`,
  PR_BEDA: "putaran perbaikan membuat PR lain (1 task = 1 PR)",
  HEAD_SAMA: "putaran perbaikan tanpa commit baru",
  PERLU_PERBAIKAN: "reviewer meminta perbaikan",
  TOLAK: "reviewer menolak pendekatan; spec perlu diubah atau task dibatalkan",
  SENSITIF_DITOLAK: "kartu sensitif ditolak pemilik di /ledger",
  SENSITIF_MENUNGGU: "menunggu persetujuan kartu sensitif di /ledger",
  REVIEW_BASI: "catatan review basi; review diulang",
  REVIEW_HILANG: "catatan review tidak ditemukan",
  KRITERIA_TIDAK_ADA: "kriteria penerimaan tidak ada di spec",
  CAIRN_HALTED: "antrean dihentikan (halted) di Cairn",
  TASK_DIBATALKAN: "task ditutup (dibatalkan) pemilik di /ledger",
  RENCANA_TASK_DIBATALKAN: "task rencana ditutup (dibatalkan) saat rencana diterapkan",
  // CI
  CI_GAGAL: "check CI gagal",
  CI_TIDAK_SUKSES: "check CI tidak sukses",
  CI_BATAS_WAKTU: "CI melewati batas waktu",
  CI_CHECK_HILANG: "check CI wajib tidak ada",
  CI_TANPA_CHECK: "tidak ada check CI",
  CI_MENUNGGU: "CI masih berjalan",
  CI_SHA_SALAH: "hasil CI untuk commit lain",
  // Merge
  MERGE_GAGAL: "merge gagal",
  MERGE_DITOLAK: "merge ditolak",
  UPDATE_MERGE_KONFLIK: "konflik saat memperbarui dari main",
  // Perencana (arahan v3, permintaan P-n)
  RENCANA_TIDAK_ADA: "perencana tidak menghasilkan rencana",
  RENCANA_BENTUK_SALAH: "rencana perencana berbentuk salah",
  RENCANA_GLOB_TIDAK_SAH: "cakupan rencana memakai pola berkas tak sah",
  RENCANA_TERLALU_BESAR: "rencana melebihi batas",
  RENCANA_SENSITIF_TIDAK_DITANDAI: "rencana menyentuh area sensitif tanpa menandainya",
  RENCANA_REPO_TIDAK_DIKENAL: "repo rencana tidak dikenal",
  KELUARAN_BENTUK_SALAH: "keluaran perencana berbentuk salah",
  KLON_BERUBAH: "perencana mengubah clone baca-saja",
  KONTRAK_ANAK_BEDA: "task anak berubah di sela penerapan rencana",
  KARTU_TERLALU_BESAR: "kartu rencana melebihi batas",
  KARTU_MASUKAN_TIDAK_VALID: "isi kartu rencana tidak sah",
  BRIEF_TIDAK_VALID: "brief perencana tidak bisa dibangun dari arahan",
  BRIEF_TERLALU_BESAR: "brief perencana terlalu besar",
  ANTREAN_ARAHAN_PENUH: "terlalu banyak arahan menunggu perencana; tunggu sampai diproses",
};

/** Awalan keluarga kode (`AWALAN:rincian`). */
export const PETA_AWALAN: Readonly<Record<string, string>> = {
  CI: "CI",
  REVIEW: "review",
  GERBANG: "gerbang pasca-review",
  HALTED: "antrean merge dihentikan",
  BASIS_GAGAL: "basis main tidak bisa disiapkan",
  SPAWN_GAGAL: "sesi gagal dimulai",
  PERENCANA_GAGAL_BERULANG: "sesi perencana gagal berulang",
};

export interface PenjelasanKode {
  /** Kode apa adanya (di-escape). */
  kode: string;
  teks: string;
  dikenal: boolean;
}

export function jelaskanKode(kode: string): PenjelasanKode {
  const tampak = tampil(kode);
  if (!RE_KODE.test(kode)) return { kode: tampak, teks: "kode tidak sah", dikenal: false };
  const pas = Object.hasOwn(PETA_KODE, kode) ? PETA_KODE[kode] : undefined;
  if (pas) return { kode: tampak, teks: pas, dikenal: true };
  const i = kode.indexOf(":");
  if (i > 0) {
    const awal = kode.slice(0, i);
    const sisa = kode.slice(i + 1);
    const keluarga = Object.hasOwn(PETA_AWALAN, awal) ? PETA_AWALAN[awal] : undefined;
    const rinci = Object.hasOwn(PETA_KODE, sisa) ? PETA_KODE[sisa] : undefined;
    if (keluarga && rinci) return { kode: tampak, teks: awal === "REVIEW" || awal === "SPAWN_GAGAL" ? rinci : `${keluarga}: ${rinci}`, dikenal: true };
    if (keluarga) return { kode: tampak, teks: keluarga, dikenal: true };
  }
  return { kode: tampak, teks: "kode tak dikenal di PWA ini", dikenal: false };
}

export interface BarisTugas {
  task: string;
  status: string;
  nada: Nada;
  slot: string;
  pr: string;
  /** `https://github.com/<repo>/pull/<n>`; null bila repo/PR tak diketahui (daemon v1, belum ada PR). */
  prUrl: string | null;
  head: string;
  diperbarui: string;
  /** null bila tak diketahui (daemon v1). */
  putaran: string | null;
  /** Sebab terakhir: berhenti, putaran ulang, atau galat sementara yang sedang diulang. */
  kode: (PenjelasanKode & { makna: string }) | null;
  /** Task menunggu pemilik → arahkan ke /ledger. */
  keLedger: boolean;
}

const NADA_STATUS: Record<TugasPwa["status"], Nada> = {
  antre: "netral",
  berjalan: "ok",
  menunggu_ci: "netral",
  menunggu_review: "netral",
  menunggu_pemilik: "perhatian",
  di_antrean_merge: "netral",
  selesai: "ok",
  berhenti: "bahaya",
};

/** Tautan PR hanya dari repo yang lolos RE_REPO dan nomor bulat positif (tak pernah dari teks bebas). */
export function urlPr(repo: string | null, pr: number | null): string | null {
  if (repo === null || pr === null || !RE_REPO.test(repo) || !Number.isSafeInteger(pr) || pr <= 0) return null;
  const [pemilik, nama] = repo.split("/");
  if (nama === "." || nama === "..") return null;
  return `https://github.com/${encodeURIComponent(pemilik)}/${encodeURIComponent(nama)}/pull/${pr}`;
}

export function labelPutaran(p: number | null): string | null {
  if (p === null) return null;
  return p === 0 ? "putaran pertama" : `perbaikan ${p}/${MAKS_PUTARAN}`;
}

export function barisTugas(t: TugasPwa): BarisTugas {
  const k = t.kode === null ? null : jelaskanKode(t.kode);
  const makna = t.status === "berhenti" ? "Berhenti" : t.putaran !== null && t.putaran > 0 && t.status !== "selesai" ? "Putaran ulang" : "Terakhir";
  return {
    task: tampil(t.task),
    status: LABEL_STATUS_TUGAS[t.status],
    nada: NADA_STATUS[t.status],
    slot: t.slot ?? "—",
    pr: t.pr === null ? "—" : `#${t.pr}`,
    prUrl: urlPr(t.repo, t.pr),
    head: t.head === null ? "—" : tampil(t.head.slice(0, 12)),
    diperbarui: jam(t.diperbarui),
    putaran: labelPutaran(t.putaran),
    kode: k ? { ...k, makna } : null,
    keLedger: t.status === "menunggu_pemilik",
  };
}

/** Urutan rincian badge aktivitas (yang selesai tidak dihitung). */
const URUT_RINCIAN: readonly TugasPwa["status"][] = [
  "berjalan",
  "menunggu_pemilik",
  "menunggu_ci",
  "menunggu_review",
  "di_antrean_merge",
  "antre",
  "berhenti",
];

/**
 * Task `berhenti` hanya dihitung di badge/ringkasan bila `diperbarui` tidak lebih tua dari batas ini:
 * berhenti lama (historis) tetap tampil di daftar tugas, tetapi tidak membuat badge "Berhenti N"
 * permanen. `diperbarui` yang tak terbaca atau di masa depan (selisih jam) tetap dihitung (lebih baik
 * terlihat daripada tersembunyi).
 */
export const BATAS_BERHENTI_BARU_MS = 24 * 60 * 60 * 1000;

/**
 * Kode berhenti yang bukan insiden: task ditutup pemilik sendiri (Cairn `dibatalkan`). Tidak dihitung
 * di badge berapa pun umurnya.
 */
const KODE_BERHENTI_DISENGAJA: ReadonlySet<string> = new Set(["TASK_DIBATALKAN"]);

/** Apakah tugas dihitung di badge/rincian aktivitas (semua status kecuali `selesai`; `berhenti` hanya yang baru). */
export function dihitungDiBadge(t: TugasPwa, sekarangMs: number): boolean {
  if (t.status !== "berhenti") return true;
  if (t.kode !== null && KODE_BERHENTI_DISENGAJA.has(t.kode)) return false;
  const ms = Date.parse(t.diperbarui);
  if (!Number.isFinite(ms)) return true;
  return sekarangMs - ms <= BATAS_BERHENTI_BARU_MS;
}

export interface RingkasAktivitas {
  teks: string;
  nada: Nada;
  rincian: { status: TugasPwa["status"]; label: string; n: number; nada: Nada }[];
  /** Task menunggu pemilik (kartu di /ledger). */
  pemilik: number;
}

/**
 * Ringkasan aktivitas daemon dari status (sesi di slot, jeda, harian) dan daftar tugas. Diturunkan di
 * klien (tanpa kunci kontrak baru): daemon mengurutkan task aktif lebih dulu, jadi batas 200 entri hanya
 * memotong task terminal lama. Prioritas: bekerja → terjeda → menunggu pemilik → CI → review → merge →
 * antre (tertahan jatah/anomali) → menganggur. `tugas` null (gagal dimuat) = hanya dari sesi. Task `berhenti`
 * dihitung hanya bila baru (`dihitungDiBadge`, ≤ `BATAS_BERHENTI_BARU_MS` pada jam `sekarangMs`).
 */
export function ringkasAktivitas(s: StatusPwa, tugas: TugasPwa[] | null, sekarangMs: number = Date.now()): RingkasAktivitas {
  const n: Partial<Record<TugasPwa["status"], number>> = {};
  for (const t of tugas ?? []) if (dihitungDiBadge(t, sekarangMs)) n[t.status] = (n[t.status] ?? 0) + 1;
  const hitung = (k: TugasPwa["status"]) => n[k] ?? 0;
  const sesi = s.slot.filter((e) => e.sesi !== null).length;
  const rincian = URUT_RINCIAN.filter((k) => hitung(k) > 0).map((k) => ({ status: k, label: LABEL_STATUS_TUGAS[k], n: hitung(k), nada: NADA_STATUS[k] }));
  const pemilik = hitung("menunggu_pemilik");
  const r = (teks: string, nada: Nada): RingkasAktivitas => ({ teks, nada, rincian, pemilik });
  if (sesi > 0) return r(`Bekerja (${sesi} sesi)`, "ok");
  if (s.jeda.terjeda) return r("Terjeda — tidak ada sesi baru", "perhatian");
  if (pemilik > 0) return r(`Menunggu pemilik (${pemilik}) di /ledger`, "perhatian");
  if (hitung("menunggu_ci") > 0) return r(`Menunggu CI (${hitung("menunggu_ci")})`, "netral");
  if (hitung("menunggu_review") > 0) return r(`Menunggu review (${hitung("menunggu_review")})`, "netral");
  if (hitung("di_antrean_merge") > 0) return r(`Di antrean merge (${hitung("di_antrean_merge")})`, "netral");
  if (hitung("antre") > 0) {
    if (s.harian.alasan) return r(`Tertahan: batas harian (${hitung("antre")} antre)`, "perhatian");
    if (s.anomaliSlot) return r(`Tertahan: anomali slot (${hitung("antre")} antre)`, "bahaya");
    return r(`Menunggu slot (${hitung("antre")} antre)`, "netral");
  }
  return r("Menganggur", "netral");
}

/** Tombol kendali yang relevan untuk status saat ini. */
export function aksiTersedia(s: StatusPwa | null): { jeda: boolean; lanjut: boolean; reset: boolean; henti: boolean } {
  if (!s) return { jeda: false, lanjut: false, reset: false, henti: false };
  return { jeda: !s.jeda.terjeda, lanjut: s.jeda.terjeda, reset: true, henti: true };
}

/**
 * Alur konfirmasi: jeda/lanjut langsung (idempoten). Reset harian: satu konfirmasi. Henti paksa:
 * KONFIRMASI GANDA (pilih target → konfirmasi eksplisit) sebelum permintaan dikirim.
 */
export type Alur =
  | { tahap: "diam" }
  | { tahap: "konfirmasi-reset" }
  | { tahap: "pilih-henti" }
  | { tahap: "konfirmasi-henti"; target: TargetHenti };

export type Langkah =
  | { jenis: "minta-reset" }
  | { jenis: "minta-henti" }
  | { jenis: "pilih-target"; target: TargetHenti }
  | { jenis: "batal" }
  | { jenis: "setuju" };

/** Transisi alur; `kirim` ≠ null hanya pada `setuju` di tahap konfirmasi. */
export function langkahAlur(a: Alur, l: Langkah): { alur: Alur; kirim: { aksi: OpKendali; slot?: TargetHenti } | null } {
  if (l.jenis === "batal") return { alur: { tahap: "diam" }, kirim: null };
  if (l.jenis === "minta-reset") return { alur: { tahap: "konfirmasi-reset" }, kirim: null };
  if (l.jenis === "minta-henti") return { alur: { tahap: "pilih-henti" }, kirim: null };
  if (l.jenis === "pilih-target") {
    return a.tahap === "pilih-henti" ? { alur: { tahap: "konfirmasi-henti", target: l.target }, kirim: null } : { alur: a, kirim: null };
  }
  // setuju
  if (a.tahap === "konfirmasi-reset") return { alur: { tahap: "diam" }, kirim: { aksi: "reset_harian" } };
  if (a.tahap === "konfirmasi-henti") return { alur: { tahap: "diam" }, kirim: { aksi: "henti_paksa", slot: a.target } };
  return { alur: a, kirim: null };
}

export const TARGET_URUT: readonly TargetHenti[] = [...SLOT, "semua"];

/**
 * Ke mana fokus keyboard/pembaca layar pindah saat alur berubah: panel pilih/konfirmasi henti saat
 * muncul (pemicunya hilang dari DOM), kembali ke tombol pemicu ("Henti paksa…" / "Reset harian")
 * saat alur selesai atau dibatalkan. null = jangan pindahkan fokus.
 */
export type TargetFokus = "panel-pilih-henti" | "panel-konfirmasi-henti" | "panel-konfirmasi-reset" | "pemicu-henti" | "pemicu-reset";
export function targetFokus(sebelum: Alur["tahap"], sekarang: Alur["tahap"]): TargetFokus | null {
  if (sebelum === sekarang) return null;
  if (sekarang === "pilih-henti") return "panel-pilih-henti";
  if (sekarang === "konfirmasi-henti") return "panel-konfirmasi-henti";
  if (sekarang === "konfirmasi-reset") return "panel-konfirmasi-reset";
  if (sebelum === "pilih-henti" || sebelum === "konfirmasi-henti") return "pemicu-henti";
  if (sebelum === "konfirmasi-reset") return "pemicu-reset";
  return null;
}

/** Elemen yang bisa difokus (DOM HTMLElement memenuhi ini; tes memakai tiruan). */
export interface BisaFokus {
  focus(): void;
  disabled?: boolean;
}
export type PetaFokus = Partial<Record<TargetFokus | "hasil", BisaFokus | null>>;

const bisaDifokus = (e: BisaFokus | null | undefined): e is BisaFokus => !!e && !e.disabled;

/**
 * Jalankan perpindahan fokus untuk `target`. Panel → fokus langsung. Pemicu yang masih disabled (kendali
 * sedang dikirim sesudah "Ya, hentikan") TIDAK bisa difokus (fokus akan jatuh ke body): kembalikan
 * "tunda" agar pemanggil mencoba lagi saat tidak sibuk (`lanjutkanFokus`).
 */
export function jalankanFokus(target: TargetFokus | null, el: PetaFokus): TargetFokus | "tunda" | null {
  if (!target) return null;
  const e = el[target];
  if (target.startsWith("pemicu-") && !bisaDifokus(e)) return "tunda";
  if (!e) return null;
  e.focus();
  return target;
}

/** Fokus tertunda setelah kendali selesai: pemicu bila sudah aktif, selain itu wilayah hasil (aria-live). */
export function lanjutkanFokus(tertunda: TargetFokus, el: PetaFokus): TargetFokus | "hasil" | null {
  const e = el[tertunda];
  if (bisaDifokus(e)) {
    e.focus();
    return tertunda;
  }
  const hasil = el.hasil;
  if (hasil) {
    hasil.focus();
    return "hasil";
  }
  return null;
}

/**
 * Penjaga urutan jawaban: setiap permintaan mengambil nomor urut saat DIMULAI; jawaban hanya diterapkan
 * bila nomornya tidak lebih tua dari jawaban terakhir yang diterapkan. Polling lama yang selesai sesudah
 * respons kendali tidak bisa menimpa status yang lebih baru.
 */
export function penjagaUrutan(): { mulai: () => number; terima: (n: number) => boolean } {
  let berikut = 0;
  let terakhir = 0;
  return {
    mulai: () => ++berikut,
    terima: (n) => {
      if (n < terakhir) return false;
      terakhir = n;
      return true;
    },
  };
}

/** Pesan setelah kendali gagal. */
export function pesanKendali(g: { galat: string; pesan: string; pasti?: boolean }): string {
  if (g.pasti === false) {
    return `${g.pesan} Hasil TIDAK PASTI: aksi mungkin sudah atau masih dijalankan daemon. Status terbaru ditampilkan; jangan ulangi tanpa memeriksanya.`;
  }
  return g.pesan;
}
