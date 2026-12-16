import type { HasilApi } from "@/lib/seneschal/browser";
import { AMBANG_MAKS, AMBANG_MIN, type KuotaPwa } from "@/lib/seneschal/kontrak";
import { penjagaUrutan, type Nada } from "@/lib/seneschal/tampilan";

/**
 * Logika panel "Kuota mingguan" di /seneschal (murni + alur tanpa React, diuji langsung). Kontrak v4:
 * `kuota` (baca) dan `atur_ambang` (kendali). Tanpa versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum
 * mendukung kuota → panel menandai "belum didukung daemon" dan polling v4 berhenti (tanpa loop ulang).
 */

const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"] as const;

/**
 * ISO UTC → "14 Des 2026 16:00 WIB" (zona Asia/Jakarta, label "WIB" eksplisit). Bulan ditulis sendiri
 * (tidak bergantung data locale ICU server/browser). Tak sah → "?".
 */
export function waktuWib(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "?";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  ) as Record<string, string>;
  return `${Number(p.day)} ${BULAN[Number(p.month) - 1]} ${p.year} ${p.hour}:${p.minute} WIB`;
}

/** Umur dalam ms → "baru saja" / "N dtk lalu" / "N mnt lalu" / "N jam lalu" / "N hari lalu". Negatif/tak hingga → "?". */
export function umurTeks(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "?";
  const dtk = Math.floor(ms / 1000);
  if (dtk < 5) return "baru saja";
  if (dtk < 60) return `${dtk} dtk lalu`;
  const mnt = Math.floor(dtk / 60);
  if (mnt < 60) return `${mnt} mnt lalu`;
  const jam = Math.floor(mnt / 60);
  if (jam < 24) return `${jam} jam lalu`;
  return `${Math.floor(jam / 24)} hari lalu`;
}

/**
 * Umur bacaan terhadap `sekarang`: waktu bacaan = (saat jawaban diterima) − `umurBacaanMs`, jadi umur terus
 * bertambah di layar tanpa menunggu muat ulang. `null` bila daemon belum pernah punya bacaan.
 * `sekarang` dijepit ke `diterimaPada` (jam layar bisa tertinggal dari saat jawaban diterima, atau jam bergeser
 * sedikit), jadi selisih negatif karena jitter tidak pernah tampil "?"; "?" hanya untuk data tak sah (NaN/negatif).
 */
export function umurBacaan(k: KuotaPwa, diterimaPada: number, sekarang: number): string | null {
  if (k.umurBacaanMs === null) return null;
  return umurTeks(Math.max(sekarang, diterimaPada) - (diterimaPada - k.umurBacaanMs));
}

/** Penyebab sesi baru ditahan; bisa lebih dari satu (jeda manual independen dari status kuota). */
export interface Penahan {
  kunci: "manual" | "ambang" | "tak_terbaca";
  teks: string;
  nada: Nada;
}

export function penahan(k: KuotaPwa): Penahan[] {
  const h: Penahan[] = [];
  if (k.jedaManual) h.push({ kunci: "manual", teks: "Dijeda manual oleh pemilik", nada: "perhatian" });
  if (k.status === "ambang") h.push({ kunci: "ambang", teks: `Ditahan: ambang ${k.ambang}% tercapai`, nada: "perhatian" });
  if (k.status === "tak_terbaca") h.push({ kunci: "tak_terbaca", teks: "Ditahan: kuota tak terbaca (gagal-tertutup)", nada: "bahaya" });
  return h;
}

export const persenTeks = (n: number) => `${n.toFixed(1).replace(".", ",")}%`;

/** Alasan bila bacaan tak terbaca, supaya "tak terbaca" saat daemon diam tidak membingungkan. */
export const CATATAN_TAK_TERBACA =
  "Bacaan kuota dianggap tak terbaca bila bacaan terakhir lebih dari 5 menit (mis. daemon sedang diam), 3 percobaan beruntun gagal, atau belum pernah ada bacaan. Sesi baru ditahan sampai ada bacaan segar.";

/** Batas atas yang boleh diisi: plafon (≤ 100) — ambang tak pernah di atas plafon. */
export const batasAmbang = (k: Pick<KuotaPwa, "plafon">) => Math.min(k.plafon, AMBANG_MAKS);

export type CekAmbang = { sah: true; nilai: number } | { sah: false; alasan: string };

/** Validasi isian: bilangan bulat desimal polos, AMBANG_MIN..plafon. */
export function cekAmbang(teks: string, plafon: number): CekAmbang {
  const t = teks.trim();
  if (t === "") return { sah: false, alasan: "Isi ambang." };
  if (!/^[0-9]{1,3}$/.test(t)) return { sah: false, alasan: "Ambang harus bilangan bulat." };
  const n = Number(t);
  if (n < AMBANG_MIN) return { sah: false, alasan: `Ambang minimal ${AMBANG_MIN}%.` };
  if (n > plafon) return { sah: false, alasan: `Ambang maksimal ${plafon}% (plafon daemon).` };
  return { sah: true, nilai: n };
}

/** Keadaan isian form ambang (lokal di panel). */
export interface FormAmbangKeadaan {
  nilai: string;
  /** true = langkah konfirmasi (Ya/Batal) sedang terbuka. */
  konfirmasi: boolean;
}
export type AksiForm = { tipe: "ketik"; nilai: string } | { tipe: "ajukan" } | { tipe: "batal" } | { tipe: "ya" } | { tipe: "selaras" };

/**
 * Langkah form ambang (murni, diuji tanpa DOM). `kirim` bukan null HANYA pada "ya" dari langkah konfirmasi
 * yang sah dan tidak sedang mengirim: tanpa menekan Ya tidak pernah ada permintaan `atur_ambang`.
 * "selaras": konfirmasi yang nilainya tak lagi sah (mis. plafon turun saat polling) ditutup, form kembali
 * bisa diedit.
 */
export function langkahForm(
  s: FormAmbangKeadaan,
  a: AksiForm,
  k: { plafon: number; mengirim: boolean }
): { form: FormAmbangKeadaan; kirim: number | null } {
  const cek = cekAmbang(s.nilai, k.plafon);
  switch (a.tipe) {
    case "ketik":
      return { form: { nilai: a.nilai, konfirmasi: false }, kirim: null };
    case "ajukan":
      return { form: cek.sah && !k.mengirim ? { ...s, konfirmasi: true } : s, kirim: null };
    case "batal":
      return { form: k.mengirim ? s : { ...s, konfirmasi: false }, kirim: null };
    case "ya":
      return s.konfirmasi && cek.sah && !k.mengirim ? { form: { ...s, konfirmasi: false }, kirim: cek.nilai } : { form: s, kirim: null };
    case "selaras":
      return { form: s.konfirmasi && !cek.sah ? { ...s, konfirmasi: false } : s, kirim: null };
  }
}

/** Keadaan pelacak fokus form (di luar DOM supaya urutannya bisa diuji tanpa browser). */
export interface KeadaanFokus {
  /** Konfirmasi sedang terbuka pada render sebelumnya. */
  sebelumnya: boolean;
  /** Konfirmasi baru ditutup; fokus dipulihkan begitu tidak sedang mengirim. */
  pulihkan: boolean;
}
export const FOKUS_AWAL: KeadaanFokus = { sebelumnya: false, pulihkan: false };
/** Ke mana fokus kembali setelah konfirmasi ditutup. */
export type TujuanFokus = "input" | "tombol";

/**
 * Tujuan fokus sesudah konfirmasi ditutup: sesudah "Ya, ubah" (ada permintaan terkirim) fokus ke tombol "Ubah…",
 * BUKAN ke input angka, supaya keyboard layar Android tidak muncul; hasilnya diumumkan wilayah aria-live.
 * Batal / penyelarasan otomatis kembali ke input (pengguna memang akan mengetik lagi).
 */
export const tujuanFokus = (kirim: number | null): TujuanFokus => (kirim !== null ? "tombol" : "input");

/**
 * Langkah fokus per render (murni). `fokus`: "grup" = pindah ke grup konfirmasi yang baru muncul; "pulih" = konfirmasi
 * sudah ditutup dan tidak sedang mengirim, pemanggil memulihkan fokus (hanya bila fokus tak dipindah pengguna ke
 * tempat lain); null = tidak ada.
 */
export function langkahFokus(s: KeadaanFokus, k: { konfirmasi: boolean; mengirim: boolean }): { keadaan: KeadaanFokus; fokus: "grup" | "pulih" | null } {
  if (k.konfirmasi) return { keadaan: { sebelumnya: true, pulihkan: false }, fokus: s.sebelumnya ? null : "grup" };
  const pulihkan = s.pulihkan || s.sebelumnya;
  if (pulihkan && !k.mengirim) return { keadaan: { sebelumnya: false, pulihkan: false }, fokus: "pulih" };
  return { keadaan: { sebelumnya: false, pulihkan }, fokus: null };
}

/** Plafon yang dipakai tampilan (form + pengiriman) berasal dari kuota terakhir: satu sumber, `batasAmbang`. */
export const plafonTampilan = (e: KeadaanKuota | null): number | null => (e ? batasAmbang(e.kuota) : null);

/** Dipanggil view saat Ya ditekan: memakai plafon keadaan terkini; tanpa keadaan → tidak mengirim. */
export function aturDariView(alir: Pick<AlirKuota, "atur">, e: KeadaanKuota | null, ambang: number): Promise<boolean> {
  const plafon = plafonTampilan(e);
  return plafon === null ? Promise.resolve(false) : alir.atur(ambang, plafon);
}

export const pesanAmbangOk = (k: KuotaPwa) => `Ambang diubah: tersimpan ${k.ambangTersimpan}%, efektif ${k.ambang}%.`;
export const PESAN_AMBANG_TIDAK_PASTI =
  "Hasil TIDAK PASTI: ambang mungkin sudah berubah. Kuota terbaru ditampilkan; periksa lalu ulangi manual bila perlu.";

/** Keadaan yang ditampilkan: `diterimaPada` (ms epoch jam browser) dipakai menghitung umur bacaan. */
export interface KeadaanKuota {
  kuota: KuotaPwa;
  diterimaPada: number;
}

export interface ApiKuota {
  ambilKuota: () => Promise<HasilApi<KuotaPwa>>;
  kirimAmbang: (ambang: number) => Promise<HasilApi<KuotaPwa>>;
}

type Galat = Extract<HasilApi<unknown>, { ok: false }>;

export interface KeluaranKuota {
  /** `true` = daemon mendukung v4; `false` = daemon lama; `null` = belum diketahui. */
  dukung: (b: boolean | null) => void;
  kuota: (k: KeadaanKuota) => void;
  galat: (g: Galat | null) => void;
  mengirim: (b: boolean) => void;
  hasil: (p: { teks: string; nada: Nada } | null) => void;
}

/**
 * Alur panel kuota. Aturan:
 * - Satu pengiriman pada satu waktu; tidak pernah mengulang otomatis.
 * - `VERSI_TIDAK_DIDUKUNG` (baca atau tulis) → `dukung(false)` dan polling berhenti sampai halaman dimuat ulang.
 * - Jawaban baca lama yang tiba sesudah jawaban atur ambang tidak menimpa keadaan baru (`penjagaUrutan`).
 * - Hasil tidak pasti → kuota dari jawaban server dipakai bila ada, selain itu dibaca ulang; tidak diulang.
 * - Sukses → keadaan dari jawaban dipakai langsung, lalu dibaca ulang (refresh).
 */
export class AlirKuota {
  private sedang = false;
  private tidakDidukung = false;
  private readonly urut = penjagaUrutan();

  constructor(
    private readonly api: ApiKuota,
    private readonly keluar: KeluaranKuota,
    private readonly jam: () => number = () => Date.now()
  ) {}

  private terapkan(n: number, r: HasilApi<KuotaPwa>) {
    if (!this.urut.terima(n)) return;
    if (r.ok) {
      this.keluar.dukung(true);
      this.keluar.kuota({ kuota: r.data, diterimaPada: this.jam() });
      this.keluar.galat(null);
    } else if (r.galat === "VERSI_TIDAK_DIDUKUNG") {
      this.tidakDidukung = true;
      this.keluar.dukung(false);
      this.keluar.galat(null);
    } else {
      this.keluar.galat(r);
    }
  }

  async muat(): Promise<void> {
    if (this.tidakDidukung) return;
    const n = this.urut.mulai();
    this.terapkan(n, await this.api.ambilKuota());
  }

  /** false = tidak dikirim (sedang mengirim / ambang tak sah / daemon belum mendukung). */
  async atur(ambang: number, plafon: number): Promise<boolean> {
    if (this.sedang || this.tidakDidukung || !cekAmbang(String(ambang), plafon).sah) return false;
    this.sedang = true;
    this.keluar.mengirim(true);
    this.keluar.hasil(null);
    let muatUlang = true;
    try {
      const r = await this.api.kirimAmbang(ambang);
      // Nomor diambil SAAT jawaban tiba: bacaan yang dimulai selama pengiriman tak menimpa hasil atur ambang.
      const n = this.urut.mulai();
      if (r.ok) {
        this.terapkan(n, r);
        this.keluar.hasil({ teks: pesanAmbangOk(r.data), nada: "ok" });
      } else if (r.galat === "VERSI_TIDAK_DIDUKUNG") {
        this.terapkan(n, r);
        muatUlang = false;
      } else if (r.pasti === false || r.galat === "JARINGAN" || r.galat === "JAWABAN_TIDAK_VALID" || /^HTTP_(200|5[0-9]{2})$/.test(r.galat)) {
        this.keluar.hasil({ teks: `${r.pesan} ${PESAN_AMBANG_TIDAK_PASTI}`, nada: "perhatian" });
        if (r.kuota) {
          this.terapkan(this.urut.mulai(), { ok: true, data: r.kuota });
          muatUlang = false;
        }
      } else {
        this.keluar.hasil({ teks: r.pesan, nada: r.galat === "AMBANG_DI_ATAS_PLAFON" || r.galat === "LAJU_TERLAMPAUI" ? "perhatian" : "bahaya" });
      }
    } finally {
      this.sedang = false;
      this.keluar.mengirim(false);
    }
    if (muatUlang) void this.muat();
    return true;
  }
}
