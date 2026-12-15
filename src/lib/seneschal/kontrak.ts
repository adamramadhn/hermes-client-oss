/**
 * Kontrak API daemon Seneschal ↔ PWA v1 + v2 + v3 + v4 (seneschal `docs/api-pwa.md`,
 * `packages/orchestrator/src/pwa/kontrak.ts`). Aturan validasi jawaban DISALIN dari daemon
 * (`statusSah`, `tugasSah`, `jawabanSah`): bentuk persis per versi, tanpa kunci tambahan, hanya
 * id/enum/angka/SHA/waktu. Perubahan kontrak (v3) wajib memperbarui berkas ini; perubahan diam-diam
 * di daemon gagal tertutup di sini (jawaban → JAWABAN_TIDAK_VALID).
 *
 * v2 = entri `tugas` + `repo`, `putaran`, `kode` (wajib, boleh null). Klien meminta v2; daemon lama
 * menjawab VERSI_TIDAK_DIDUKUNG (op tidak dijalankan) → klien mengulang sekali dengan v1.
 *
 * v3 = v2 + op `arahan` (tulis: arahan pemilik → permintaan perencanaan `P-n`, idempoten per `kunci`) dan
 * `arahan_daftar` (≤ 50 permintaan terbaru, tanpa teks). Bentuk op lama di v3 identik dengan v2, jadi op
 * lama tetap diminta v2 (dengan jatuh ke v1); HANYA op arahan memakai v3, tanpa versi mundur: daemon yang
 * menjawab VERSI_TIDAK_DIDUKUNG belum mendukung arahan (UI menyembunyikan kotaknya).
 *
 * v4 = v3 + op `kuota` (baca: ringkasan kuota mingguan/ambang/probe) dan `atur_ambang` (tulis: `{ambang: 1..100}`,
 * di atas plafon root → `AMBANG_DI_ATAS_PLAFON`). Bentuk op v1-v3 di v4 identik, jadi op lama tetap diminta v2;
 * HANYA op kuota memakai v4, tanpa versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum mendukung kuota (UI
 * menandai panelnya). Op v4 pada v1-v3 = `OP_TIDAK_DIKENAL` di daemon (tak pernah dikirim dari sini).
 *
 * Dipakai server (route handler) dan browser (validasi ulang); tidak ada teks bebas dari daemon.
 */

/** Versi yang diminta lebih dulu untuk op lama (status/tugas/kendali); bentuknya sama di v3. */
export const VERSI_API_PWA = 2;
/** Versi op arahan (hanya v3). */
export const VERSI_ARAHAN = 3;
/** Versi op kuota (hanya v4). */
export const VERSI_KUOTA = 4;
export const VERSI_DIDUKUNG = [1, 2, 3, 4] as const;
export type VersiPwa = (typeof VERSI_DIDUKUNG)[number];
export const OP_BACA = ["status", "tugas"] as const;
export const OP_KENDALI = ["jeda", "lanjut", "reset_harian", "henti_paksa"] as const;
export const OP_ARAHAN = ["arahan", "arahan_daftar"] as const;
export const OP_KUOTA = ["kuota", "atur_ambang"] as const;
export type OpBaca = (typeof OP_BACA)[number];
export type OpKendali = (typeof OP_KENDALI)[number];
export type OpArahan = (typeof OP_ARAHAN)[number];
export type OpKuota = (typeof OP_KUOTA)[number];
export type OpPwa = OpBaca | OpKendali | OpArahan | OpKuota;

export const SLOT = ["p1", "p2", "rev", "plan"] as const;
export type Slot = (typeof SLOT)[number];
export const JENIS_SLOT: Readonly<Record<Slot, "pekerja" | "reviewer" | "perencana">> = {
  p1: "pekerja",
  p2: "pekerja",
  rev: "reviewer",
  plan: "perencana",
};
export const TARGET_HENTI = [...SLOT, "semua"] as const;
export type TargetHenti = (typeof TARGET_HENTI)[number];

/** Kode galat tetap daemon (docs/api-pwa.md "Kode galat"). */
export const KODE_DAEMON = [
  "PEER_DITOLAK",
  "PESAN_TERLALU_BESAR",
  "PROTOKOL_TIDAK_VALID",
  "VERSI_TIDAK_DIDUKUNG",
  "OP_TIDAK_DIKENAL",
  "ARG_TIDAK_VALID",
  "LAJU_TERLAMPAUI",
  "BATAS_WAKTU",
  "KENDALI_ANTRE_PENUH",
  "GAGAL_INTERNAL",
  "JAWABAN_TIDAK_VALID",
  /** v3 `arahan`: kunci sudah dipakai permintaan dengan teks lain (pasti: tak ada yang dibuat). */
  "KUNCI_BENTROK",
  /** v3 `arahan`: sudah 10 arahan `baru` menunggu perencana (pasti: tak ada yang dibuat). */
  "ANTREAN_ARAHAN_PENUH",
  /** v4 `atur_ambang`: bilangan bulat 1..100 tetapi di atas plafon root; ambang tidak diubah (pasti). */
  "AMBANG_DI_ATAS_PLAFON",
] as const;
export type KodeDaemon = (typeof KODE_DAEMON)[number];

/** Hasil kendali yang TIDAK PASTI (aksi mungkin sudah/masih berjalan): baca `status` lagi, jangan ulang. */
export const KODE_TIDAK_PASTI: readonly KodeDaemon[] = ["BATAS_WAKTU", "GAGAL_INTERNAL", "JAWABAN_TIDAK_VALID"];

export const SEBAB_JEDA = ["BELUM_ADA", "TAK_TERBACA", "TAK_DIKENAL", "DIJEDA"] as const;
export const ALASAN_HARIAN = ["BATAS_HARIAN_HABIS", "BATAS_HARIAN_RUSAK"] as const;
export const STATUS_TUGAS = [
  "antre",
  "berjalan",
  "menunggu_ci",
  "menunggu_review",
  "menunggu_pemilik",
  "di_antrean_merge",
  "selesai",
  "berhenti",
] as const;
/** `STATUS_PERMINTAAN` daemon (daemon/status.ts). */
export const STATUS_PERMINTAAN = ["baru", "diterapkan", "gagal", "dibatalkan"] as const;
export type StatusPermintaan = (typeof STATUS_PERMINTAAN)[number];
/** `BATAS_KONTRAK.arahan` daemon. */
export const BATAS_ARAHAN = 50;
/** `MAKS_BYTE_ARAHAN` daemon: byte UTF-8 dari `JSON.stringify(teks)` tanpa dua tanda kutip, sesudah NFC. */
export const MAKS_BYTE_ARAHAN = 3000;
/** `RE_KUNCI_ARAHAN` daemon. */
export const RE_KUNCI_ARAHAN = /^[A-Za-z0-9_-]{16,64}$/;
/** `BATAS_MAKS_HARIAN` daemon (penjadwal/harian.ts). */
export const BATAS_MAKS_HARIAN = 10_000;
export const BATAS_TUGAS = 200;
/** `MAKS_PUTARAN_ALUR` daemon (daemon/fase.ts): 0 = putaran pertama, 1..3 = perbaikan. */
export const MAKS_PUTARAN = 3;

export const STATUS_KUOTA = ["normal", "ambang", "tak_terbaca"] as const;
export type StatusKuota = (typeof STATUS_KUOTA)[number];
/** `BATAS_PROBE_PWA` daemon: batas atas anggaran probe harian. */
export const BATAS_PROBE = 1000;
/** Batas ambang/plafon (bilangan bulat 1..100). */
export const AMBANG_MIN = 1;
export const AMBANG_MAKS = 100;

/**
 * Jawaban `kuota` dan `atur_ambang` (v4). `terbaca` ⇔ `status` ≠ `tak_terbaca`. `ambang` = efektif = min(`ambangTersimpan`,
 * `plafon`). `status` `ambang` = sesi baru ditahan karena kuota; `jedaManual` = jeda pemilik (independen).
 * `utilisasiPersen`/`resetsAt`/`umurBacaanMs`: ketiganya ada atau ketiganya null.
 */
export interface KuotaPwa {
  terbaca: boolean;
  utilisasiPersen: number | null;
  resetsAt: string | null;
  umurBacaanMs: number | null;
  ambang: number;
  ambangTersimpan: number;
  plafon: number;
  status: StatusKuota;
  jedaManual: boolean;
  probeSisaHariIni: number;
  probeMaksHarian: number;
}

export interface StatusPwa {
  jeda: { terjeda: boolean; sebab: (typeof SEBAB_JEDA)[number] | null };
  harian: { maks: number; sisa: number; alasan: (typeof ALASAN_HARIAN)[number] | null };
  slot: { slot: Slot; jenis: (typeof JENIS_SLOT)[Slot]; sesi: string | null }[];
  anomaliSlot: boolean;
  waktu: string;
}

/** Entri `tugas` v1 (bentuk lama persis). */
export interface TugasPwaV1 {
  task: string;
  status: (typeof STATUS_TUGAS)[number];
  slot: Slot | null;
  pr: number | null;
  head: string | null;
  diperbarui: string;
}

/** Entri `tugas` v2. Data dari daemon v1 dinormalkan ke bentuk ini dengan `repo`/`putaran`/`kode` null. */
export interface TugasPwa extends TugasPwaV1 {
  /** `pemilik/nama` GitHub (RE_REPO), bukan teks bebas. */
  repo: string | null;
  putaran: number | null;
  /** Kode status tetap daemon (RE_KODE). */
  kode: string | null;
}

/** Jawaban `arahan` (v3): status permintaan SAAT INI. */
export interface HasilArahanPwa {
  permintaan: string;
  status: StatusPermintaan;
}

/** Entri `arahan_daftar` (v3), tanpa teks. `task` (induk Cairn) hanya bila `diterapkan`. */
export interface ArahanPwa {
  id: string;
  status: StatusPermintaan;
  kode: string | null;
  dibuat: string;
  task: string | null;
}

export const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_P = /^P-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;
const RE_WAKTU = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const RE_ID_SESI = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Sama dengan `RE_REPO_PWA` daemon. */
export const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
/** Sama dengan `RE_KODE_STATUS` daemon (daemon/fase.ts). */
export const RE_KODE = /^[A-Z0-9_:.-]{1,128}$/;

const polos = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const kunciPas = (o: Record<string, unknown>, wajib: string[], opsional: string[] = []) =>
  wajib.every((k) => Object.prototype.hasOwnProperty.call(o, k)) &&
  Object.keys(o).every((k) => wajib.includes(k) || opsional.includes(k));
const salahSatu = <T extends string>(daftar: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (daftar as readonly string[]).includes(v);
const bulat = (v: unknown, maks: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= maks;

export function statusSah(x: unknown): x is StatusPwa {
  if (!polos(x) || !kunciPas(x, ["jeda", "harian", "slot", "anomaliSlot", "waktu"])) return false;
  const { jeda: j, harian: h, slot: s } = x;
  if (!polos(j) || !kunciPas(j, ["terjeda", "sebab"]) || typeof j.terjeda !== "boolean") return false;
  if (j.terjeda ? !salahSatu(SEBAB_JEDA, j.sebab) : j.sebab !== null) return false;
  if (!polos(h) || !kunciPas(h, ["maks", "sisa", "alasan"])) return false;
  if (!bulat(h.maks, BATAS_MAKS_HARIAN) || !bulat(h.sisa, h.maks)) return false;
  if (h.alasan === null ? h.sisa < 1 : !salahSatu(ALASAN_HARIAN, h.alasan) || h.sisa !== 0) return false;
  if (!Array.isArray(s) || s.length !== SLOT.length) return false;
  const slotSah = s.every(
    (e, i) =>
      polos(e) &&
      kunciPas(e, ["slot", "jenis", "sesi"]) &&
      e.slot === SLOT[i] &&
      e.jenis === JENIS_SLOT[SLOT[i]] &&
      (e.sesi === null || (typeof e.sesi === "string" && RE_ID_SESI.test(e.sesi)))
  );
  const sesi = slotSah ? (s as { sesi: string | null }[]).map((e) => e.sesi).filter((v) => v !== null) : [];
  return (
    slotSah &&
    new Set(sesi).size === sesi.length &&
    typeof x.anomaliSlot === "boolean" &&
    typeof x.waktu === "string" &&
    RE_WAKTU.test(x.waktu)
  );
}

const KUNCI_TUGAS_V1 = ["task", "status", "slot", "pr", "head", "diperbarui"];
const KUNCI_TUGAS_V2 = [...KUNCI_TUGAS_V1, "repo", "putaran", "kode"];

/** Entri `tugas` sah untuk versi `v` (bawaan terbaru). v1: bentuk lama persis; v2: + repo/putaran/kode. */
export function tugasSah(x: unknown, v: VersiPwa = VERSI_API_PWA): x is TugasPwa {
  if (!polos(x)) return false;
  if (v === 1) return kunciPas(x, KUNCI_TUGAS_V1) && tugasDasarSah(x);
  return (
    kunciPas(x, KUNCI_TUGAS_V2) &&
    tugasDasarSah(x) &&
    (x.repo === null || (typeof x.repo === "string" && RE_REPO.test(x.repo))) &&
    (x.putaran === null || bulat(x.putaran, MAKS_PUTARAN)) &&
    (x.kode === null || (typeof x.kode === "string" && RE_KODE.test(x.kode))) &&
    (x.status === "berjalan") === (x.slot !== null)
  );
}

function tugasDasarSah(x: Record<string, unknown>): boolean {
  return (
    typeof x.task === "string" &&
    RE_TASK.test(x.task) &&
    salahSatu(STATUS_TUGAS, x.status) &&
    (x.slot === null || salahSatu(SLOT, x.slot)) &&
    (x.pr === null || (bulat(x.pr, Number.MAX_SAFE_INTEGER) && (x.pr as number) > 0)) &&
    (x.head === null || (typeof x.head === "string" && RE_SHA.test(x.head))) &&
    typeof x.diperbarui === "string" &&
    RE_WAKTU.test(x.diperbarui)
  );
}

/** Daftar `tugas` sah untuk versi `v`. Tak pernah melempar. */
export function daftarTugasSah(x: unknown, v: VersiPwa): x is TugasPwa[] {
  try {
    return Array.isArray(x) && x.length <= BATAS_TUGAS && x.every((t) => tugasSah(t, v));
  } catch {
    return false;
  }
}

/** Entri v1 tervalidasi → bentuk v2 (`repo`/`putaran`/`kode` tidak diketahui = null). */
export const keV2 = (t: TugasPwaV1): TugasPwa => ({
  task: t.task,
  status: t.status,
  slot: t.slot,
  pr: t.pr,
  head: t.head,
  diperbarui: t.diperbarui,
  repo: null,
  putaran: null,
  kode: null,
});

const RE_KONTROL_ARAHAN = /[^\P{Cc}\n\t]/u;
const RE_SURROGATE = /\p{Cs}/u;
const ENKODER = new TextEncoder();

/** Ukuran teks arahan (aturan `ukuranArahan` daemon): byte UTF-8 `JSON.stringify(teks)` tanpa kutip. */
export function ukuranArahan(teks: string): number {
  return ENKODER.encode(JSON.stringify(teks)).length - 2;
}

/**
 * Teks arahan sah, dinormalisasi NFC, atau null (aturan `teksArahan` daemon persis): string, tak kosong
 * sesudah trim, tanpa kontrol selain \n/\t, tanpa surrogate tunggal, `ukuranArahan` ≤ 3000. Tak pernah melempar.
 */
export function teksArahan(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const n = x.normalize("NFC");
  if (n.trim() === "" || RE_KONTROL_ARAHAN.test(n) || RE_SURROGATE.test(n)) return null;
  return ukuranArahan(n) <= MAKS_BYTE_ARAHAN ? n : null;
}

export function hasilArahanSah(x: unknown): x is HasilArahanPwa {
  return (
    polos(x) &&
    kunciPas(x, ["permintaan", "status"]) &&
    typeof x.permintaan === "string" &&
    RE_P.test(x.permintaan) &&
    salahSatu(STATUS_PERMINTAAN, x.status)
  );
}

/** Daftar `arahan_daftar` sah (≤ 50, id unik, task ⇒ diterapkan). Tak pernah melempar. */
export function daftarArahanSah(x: unknown): x is ArahanPwa[] {
  try {
    if (!Array.isArray(x) || x.length > BATAS_ARAHAN) return false;
    const id = new Set<unknown>();
    return x.every((e: unknown) => {
      if (!polos(e) || !kunciPas(e, ["id", "status", "kode", "dibuat", "task"]) || id.has(e.id)) return false;
      id.add(e.id);
      return (
        typeof e.id === "string" &&
        RE_P.test(e.id) &&
        salahSatu(STATUS_PERMINTAAN, e.status) &&
        (e.kode === null || (typeof e.kode === "string" && RE_KODE.test(e.kode))) &&
        typeof e.dibuat === "string" &&
        RE_WAKTU.test(e.dibuat) &&
        (e.task === null || (typeof e.task === "string" && RE_TASK.test(e.task) && e.status === "diterapkan"))
      );
    });
  } catch {
    return false;
  }
}

/** Validasi `hasil` untuk op dan versi (sama dengan `jawabanSah` daemon). Tak pernah melempar. */
export function hasilSah(op: OpPwa, x: unknown, v: VersiPwa = VERSI_API_PWA): boolean {
  try {
    if (op === "kuota" || op === "atur_ambang") return v >= 4 && kuotaSah(x);
    if (op === "arahan") return v >= 3 && hasilArahanSah(x);
    if (op === "arahan_daftar") return v >= 3 && polos(x) && kunciPas(x, ["arahan"]) && daftarArahanSah(x.arahan);
    if (op === "tugas") {
      if (!polos(x) || !kunciPas(x, ["tugas"])) return false;
      return daftarTugasSah(x.tugas, v);
    }
    return statusSah(x);
  } catch {
    return false;
  }
}

const KUNCI_KUOTA = [
  "terbaca",
  "utilisasiPersen",
  "resetsAt",
  "umurBacaanMs",
  "ambang",
  "ambangTersimpan",
  "plafon",
  "status",
  "jedaManual",
  "probeSisaHariIni",
  "probeMaksHarian",
];
const persen1 = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 150 && Math.abs(x * 10 - Math.round(x * 10)) < 1e-9;
/** Bilangan bulat JSON 1..100 (ambang/plafon; aturan `persenBulat` daemon). */
export const ambangSah = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= AMBANG_MIN && (x as number) <= AMBANG_MAKS;

/** Hasil `kuota`/`atur_ambang` sah (aturan `kuotaSah` daemon persis, tanpa kunci tambahan). Tak pernah melempar. */
export function kuotaSah(x: unknown): x is KuotaPwa {
  try {
    if (!polos(x) || !kunciPas(x, KUNCI_KUOTA)) return false;
    if (
      typeof x.terbaca !== "boolean" ||
      typeof x.jedaManual !== "boolean" ||
      !salahSatu(STATUS_KUOTA, x.status) ||
      x.terbaca !== (x.status !== "tak_terbaca") ||
      !ambangSah(x.ambang) ||
      !ambangSah(x.ambangTersimpan) ||
      !ambangSah(x.plafon) ||
      x.ambang !== Math.min(x.ambangTersimpan, x.plafon) ||
      !bulat(x.probeMaksHarian, BATAS_PROBE) ||
      !bulat(x.probeSisaHariIni, x.probeMaksHarian)
    )
      return false;
    if (x.utilisasiPersen !== null && !persen1(x.utilisasiPersen)) return false;
    if (x.resetsAt !== null && !(typeof x.resetsAt === "string" && RE_WAKTU.test(x.resetsAt))) return false;
    if (x.umurBacaanMs !== null && !bulat(x.umurBacaanMs, Number.MAX_SAFE_INTEGER)) return false;
    const ada = [x.utilisasiPersen, x.resetsAt, x.umurBacaanMs].map((v) => v !== null);
    if (!ada.every((v) => v === ada[0])) return false;
    return !x.terbaca || ada[0] === true;
  } catch {
    return false;
  }
}

export type Amplop =
  | { ok: true; hasil: unknown }
  | { ok: false; galat: KodeDaemon };

/**
 * Validasi amplop jawaban satu baris untuk permintaan versi `v`: `{"v":<v>,"id":<id>,"ok":true,"hasil":…}`
 * atau `{"v":<v atau 1>,"id":<id|null>,"ok":false,"galat":"KODE"}`. Amplop sukses wajib versi yang
 * diminta; amplop galat boleh `v:1` (daemon memakai v1 bila versi belum terbaca/tidak didukung, juga
 * daemon lama). `id` wajib sama dengan permintaan (null hanya untuk galat yang terjadi sebelum `id`
 * bisa diurai, mis. LAJU_TERLAMPAUI). Tak sah → null.
 */
export function uraiAmplop(baris: string, idMinta: string, op: OpPwa, v: VersiPwa = VERSI_API_PWA): Amplop | null {
  let m: unknown;
  try {
    m = JSON.parse(baris);
  } catch {
    return null;
  }
  if (!polos(m) || typeof m.ok !== "boolean") return null;
  if (m.ok) {
    if (m.v !== v || !kunciPas(m, ["v", "id", "ok", "hasil"]) || m.id !== idMinta) return null;
    return hasilSah(op, m.hasil, v) ? { ok: true, hasil: m.hasil } : null;
  }
  if (m.v !== v && m.v !== 1) return null;
  if (!kunciPas(m, ["v", "id", "ok", "galat"]) || !salahSatu(KODE_DAEMON, m.galat)) return null;
  if (m.id !== idMinta && m.id !== null) return null;
  return { ok: false, galat: m.galat };
}

/** Baris permintaan; hanya dibangun dari op/slot tervalidasi (tak pernah dari input mentah klien). */
export function barisPermintaan(id: string, op: OpPwa, slot?: TargetHenti, v: VersiPwa = VERSI_API_PWA): string {
  if (!RE_ID.test(id)) throw new Error("id tidak sah");
  if (!(VERSI_DIDUKUNG as readonly unknown[]).includes(v)) throw new Error("versi tidak sah");
  if (!salahSatu(OP_BACA, op) && !salahSatu(OP_KENDALI, op)) throw new Error("op tidak sah");
  if (op === "henti_paksa") {
    if (!salahSatu(TARGET_HENTI, slot)) throw new Error("slot tidak sah");
    return `${JSON.stringify({ v, id, op, arg: { slot } })}\n`;
  }
  if (slot !== undefined) throw new Error("arg hanya untuk henti_paksa");
  return `${JSON.stringify({ v, id, op })}\n`;
}

/**
 * Baris permintaan op kuota (v4). `kuota` tanpa arg; `atur_ambang` wajib `ambang` bilangan bulat 1..100 (plafon
 * dicek daemon). Tak pernah meneruskan input mentah; melempar bila tidak sah.
 */
export function barisKuota(id: string, op: OpKuota, ambang?: number): string {
  if (!RE_ID.test(id)) throw new Error("id tidak sah");
  if (op === "kuota") {
    if (ambang !== undefined) throw new Error("kuota tanpa arg");
    return `${JSON.stringify({ v: VERSI_KUOTA, id, op })}\n`;
  }
  if (op !== "atur_ambang") throw new Error("op tidak sah");
  if (!ambangSah(ambang)) throw new Error("ambang tidak sah");
  return `${JSON.stringify({ v: VERSI_KUOTA, id, op, arg: { ambang } })}\n`;
}

/**
 * Baris permintaan op arahan (v3). `arahan`: teks divalidasi + NFC ulang di sini dan kunci dicek (tak pernah
 * meneruskan input mentah); `arahan_daftar` tanpa arg. Melempar bila tidak sah.
 */
export function barisArahan(id: string, op: OpArahan, arg?: { teks: string; kunci: string }): string {
  if (!RE_ID.test(id)) throw new Error("id tidak sah");
  if (op === "arahan_daftar") {
    if (arg !== undefined) throw new Error("arahan_daftar tanpa arg");
    return `${JSON.stringify({ v: VERSI_ARAHAN, id, op })}\n`;
  }
  if (op !== "arahan") throw new Error("op tidak sah");
  const teks = teksArahan(arg?.teks);
  if (teks === null || typeof arg?.kunci !== "string" || !RE_KUNCI_ARAHAN.test(arg.kunci)) throw new Error("arg arahan tidak sah");
  return `${JSON.stringify({ v: VERSI_ARAHAN, id, op, arg: { teks, kunci: arg.kunci } })}\n`;
}
