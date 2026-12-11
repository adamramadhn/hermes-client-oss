import { tampil } from "@/lib/ledger/escape";
import type { HasilApi } from "@/lib/seneschal/browser";
import {
  MAKS_BYTE_ARAHAN,
  RE_KUNCI_ARAHAN,
  teksArahan,
  ukuranArahan,
  type ArahanPwa,
  type HasilArahanPwa,
  type StatusPermintaan,
} from "@/lib/seneschal/kontrak";
import { jelaskanKode, penjagaUrutan, type Nada, type PenjelasanKode } from "@/lib/seneschal/tampilan";

/**
 * Logika kotak "Arahan baru" di /seneschal (murni + alur tanpa React, diuji langsung). Kontrak v3:
 * `arahan` (idempoten per `kunci`) dan `arahan_daftar`. Approval tetap hanya di /ledger (K4).
 */

export const KUNCI_PENYIMPANAN = "seneschal.arahan.draf.v1";

/** Draf yang disimpan agar tak hilang saat layar HP mati / tab dimuat ulang. */
export interface Draf {
  teks: string;
  /** Kunci idempoten draf ini; dipakai ULANG untuk pengulangan manual teks yang sama. */
  kunci: string;
  /** Sudah pernah dikirim (hasil gagal/tidak pasti): teks berubah → kunci baru. */
  dicoba: boolean;
}

/** Subset `Storage` (localStorage); setiap akses dibungkus try/catch (mode privat, kuota, diblokir). */
export interface Penyimpanan {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** Kunci acak 22 karakter base64url (128 bit) — lolos `RE_KUNCI_ARAHAN`. */
export function kunciBaru(acak: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const b = acak(new Uint8Array(16));
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function bacaDraf(p: Penyimpanan | null): Draf | null {
  try {
    const mentah = p?.getItem(KUNCI_PENYIMPANAN);
    if (!mentah) return null;
    const d = JSON.parse(mentah) as Record<string, unknown>;
    if (typeof d?.teks !== "string" || typeof d.kunci !== "string" || !RE_KUNCI_ARAHAN.test(d.kunci) || typeof d.dicoba !== "boolean") return null;
    return { teks: d.teks.slice(0, 20_000), kunci: d.kunci, dicoba: d.dicoba };
  } catch {
    return null;
  }
}

export function simpanDraf(p: Penyimpanan | null, d: Draf): void {
  try {
    if (d.teks === "" && !d.dicoba) p?.removeItem(KUNCI_PENYIMPANAN);
    else p?.setItem(KUNCI_PENYIMPANAN, JSON.stringify(d));
  } catch {}
}

export function hapusDraf(p: Penyimpanan | null): void {
  try {
    p?.removeItem(KUNCI_PENYIMPANAN);
  } catch {}
}

/** CRLF/CR → LF (daemon menolak `\r`); selain itu teks apa adanya. */
export const normalBaris = (t: string) => t.replace(/\r\n?/g, "\n");

export interface HitungArahan {
  /** Ukuran menurut aturan daemon (byte terkode JSON, sesudah NFC). */
  ukuran: number;
  sisa: number;
  sah: boolean;
  alasan: "kosong" | "kebesaran" | "karakter" | null;
}

export function hitungArahan(teks: string): HitungArahan {
  const t = normalBaris(teks);
  const ukuran = ukuranArahan(t.normalize("NFC"));
  const sisa = MAKS_BYTE_ARAHAN - ukuran;
  if (t.trim() === "") return { ukuran, sisa, sah: false, alasan: "kosong" };
  if (sisa < 0) return { ukuran, sisa, sah: false, alasan: "kebesaran" };
  return teksArahan(t) === null ? { ukuran, sisa, sah: false, alasan: "karakter" } : { ukuran, sisa, sah: true, alasan: null };
}

export const LABEL_STATUS_ARAHAN: Record<StatusPermintaan, { teks: string; nada: Nada }> = {
  baru: { teks: "Menunggu perencana", nada: "netral" },
  diterapkan: { teks: "Task disusun — setujui di /ledger", nada: "perhatian" },
  gagal: { teks: "Gagal", nada: "bahaya" },
  dibatalkan: { teks: "Dibatalkan", nada: "netral" },
};

export interface BarisArahan {
  id: string;
  status: string;
  nada: Nada;
  kode: PenjelasanKode | null;
  dibuat: string;
  task: string | null;
}

const waktu = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "?"
    : d.toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

function jelaskan(kode: string): PenjelasanKode {
  const m = /^CAIRN_([0-9]{3})$/.exec(kode);
  if (m) return { kode: tampil(kode), teks: `Cairn menolak penerapan rencana (HTTP ${m[1]})`, dikenal: true };
  return jelaskanKode(kode);
}

export function barisArahan(a: ArahanPwa): BarisArahan {
  const l = LABEL_STATUS_ARAHAN[a.status];
  return {
    id: tampil(a.id),
    status: l.teks,
    nada: l.nada,
    kode: a.kode === null ? null : jelaskan(a.kode),
    dibuat: waktu(a.dibuat),
    task: a.task === null ? null : tampil(a.task),
  };
}

export const pesanSukses = (h: HasilArahanPwa) =>
  `${h.permintaan} diterima — perencana akan menyusun task; setujui kartunya di /ledger.`;
export const PESAN_TIDAK_PASTI =
  "Hasil TIDAK PASTI: arahan mungkin sudah tercatat. Periksa daftar di bawah; bila tidak ada, tekan Kirim lagi (kunci sama, tidak akan ganda).";

export interface ApiArahan {
  ambilArahan: () => Promise<HasilApi<ArahanPwa[]>>;
  kirimArahan: (teks: string, kunci: string) => Promise<HasilApi<HasilArahanPwa>>;
}

type Galat = Extract<HasilApi<unknown>, { ok: false }>;

export interface KeluaranArahan {
  /** `true` = daemon mendukung v3; `false` = daemon lama (kotak disembunyikan); `null` = belum diketahui. */
  dukung: (b: boolean | null) => void;
  daftar: (d: ArahanPwa[]) => void;
  galatDaftar: (g: Galat | null) => void;
  draf: (d: Draf) => void;
  mengirim: (b: boolean) => void;
  hasil: (p: { teks: string; nada: Nada } | null) => void;
}

/**
 * Alur kotak arahan. Aturan:
 * - Satu kiriman pada satu waktu; tidak pernah mengulang otomatis.
 * - Kunci melekat ke draf: kirim ulang teks yang sama = kunci sama (idempoten di daemon); teks diubah
 *   sesudah percobaan = kunci baru. Draf (teks + kunci) disimpan sebelum dikirim, dihapus sesudah sukses.
 * - Hasil tidak pasti → daftar dibaca ulang (dari jawaban server bila ada), draf dipertahankan.
 * - `VERSI_TIDAK_DIDUKUNG` → daemon belum mendukung arahan.
 */
export class AlirArahan {
  private d: Draf;
  private sedang = false;
  /** Review #30 C1: daemon lama terdeteksi → berhenti polling v3 sampai halaman dimuat ulang. */
  private tidakDidukung = false;
  private readonly urut = penjagaUrutan();

  constructor(
    private readonly api: ApiArahan,
    private readonly keluar: KeluaranArahan,
    private readonly simpan: Penyimpanan | null,
    private readonly kunci: () => string = () => kunciBaru()
  ) {
    this.d = bacaDraf(simpan) ?? { teks: "", kunci: this.kunci(), dicoba: false };
  }

  get draf(): Draf {
    return this.d;
  }

  private setel(d: Draf) {
    this.d = d;
    simpanDraf(this.simpan, d);
    this.keluar.draf(d);
  }

  ubah(teksMentah: string): void {
    const teks = normalBaris(teksMentah);
    if (teks === this.d.teks) return;
    this.setel(this.d.dicoba ? { teks, kunci: this.kunci(), dicoba: false } : { ...this.d, teks });
  }

  private terapkanDaftar(n: number, r: HasilApi<ArahanPwa[]>) {
    if (!this.urut.terima(n)) return;
    if (r.ok) {
      this.keluar.dukung(true);
      this.keluar.daftar(r.data);
      this.keluar.galatDaftar(null);
    } else if (r.galat === "VERSI_TIDAK_DIDUKUNG") {
      this.tidakDidukung = true;
      this.keluar.dukung(false);
      this.keluar.galatDaftar(null);
    } else {
      this.keluar.galatDaftar(r);
    }
  }

  async muat(): Promise<void> {
    if (this.tidakDidukung) return;
    const n = this.urut.mulai();
    this.terapkanDaftar(n, await this.api.ambilArahan());
  }

  /** false = tidak dikirim (sedang mengirim / teks tak sah). */
  async kirim(): Promise<boolean> {
    if (this.sedang || !hitungArahan(this.d.teks).sah) return false;
    this.sedang = true;
    this.keluar.mengirim(true);
    this.keluar.hasil(null);
    const kirim = { ...this.d, dicoba: true };
    this.setel(kirim);
    let muatUlang = true;
    try {
      const r = await this.api.kirimArahan(kirim.teks, kirim.kunci);
      if (r.ok) {
        hapusDraf(this.simpan);
        this.d = { teks: "", kunci: this.kunci(), dicoba: false };
        this.keluar.draf(this.d);
        this.keluar.hasil({ teks: pesanSukses(r.data), nada: "ok" });
      } else if (r.galat === "VERSI_TIDAK_DIDUKUNG") {
        this.tidakDidukung = true;
        this.keluar.dukung(false);
        muatUlang = false;
      } else if (r.galat === "KUNCI_BENTROK") {
        // Pasti tidak dibuat: draf ini mendapat kunci baru (kiriman berikutnya = arahan baru).
        this.setel({ ...this.d, kunci: this.kunci(), dicoba: false });
        this.keluar.hasil({ teks: r.pesan, nada: "bahaya" });
      } else if (r.galat === "ANTREAN_ARAHAN_PENUH") {
        // Pasti tidak dibuat: draf DAN kuncinya dipertahankan (kirim lagi nanti = arahan yang sama).
        this.keluar.hasil({ teks: r.pesan, nada: "perhatian" });
      } else if (
        r.pasti === false ||
        r.galat === "JARINGAN" ||
        // Review #30 S2: HTTP 200 dengan jawaban tak sesuai kontrak = daemon mungkin sudah membuat P-n.
        r.galat === "JAWABAN_TIDAK_VALID" ||
        /^HTTP_(200|5[0-9]{2})$/.test(r.galat)
      ) {
        // Server/daemon mungkin sudah mencatatnya (juga bila koneksi putus setelah terkirim).
        this.keluar.hasil({ teks: `${r.pesan} ${PESAN_TIDAK_PASTI}`, nada: "perhatian" });
        if (r.arahan) {
          this.terapkanDaftar(this.urut.mulai(), { ok: true, data: r.arahan });
          muatUlang = false;
        }
      } else {
        this.keluar.hasil({ teks: r.pesan, nada: "bahaya" });
      }
    } finally {
      this.sedang = false;
      this.keluar.mengirim(false);
    }
    if (muatUlang) void this.muat();
    return true;
  }
}
