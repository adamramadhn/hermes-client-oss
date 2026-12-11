import type { DaftarTugas, HasilApi } from "@/lib/seneschal/browser";
import type { OpKendali, StatusPwa, TargetHenti } from "@/lib/seneschal/kontrak";
import { penjagaUrutan, pesanKendali, type Nada } from "@/lib/seneschal/tampilan";

/**
 * Aliran data halaman /seneschal tanpa React (diuji langsung, review #24 B1/B2).
 *
 * Aturan urutan status:
 * - Jawaban kendali SELALU diterapkan dan mengambil nomor urut saat TIBA (bukan saat dimulai):
 *   status yang dikembalikan daemon sesudah aksi adalah yang terbaru yang diketahui.
 * - `muat` yang DIMULAI selama kendali berjalan diabaikan, kapan pun tibanya: daemon bisa menjawabnya
 *   dengan status sebelum aksi (kendali berurutan di daemon, baca tidak).
 * - `muat` yang dimulai sebelum kendali tetapi tiba sesudah jawaban kendali diabaikan (nomornya lebih tua).
 * - Antar-`muat`: yang lebih tua tidak menimpa yang lebih baru.
 */

export interface ApiSeneschal {
  ambilStatus: () => Promise<HasilApi<StatusPwa>>;
  ambilTugas: () => Promise<HasilApi<DaftarTugas>>;
  kirimKendali: (aksi: OpKendali, slot?: TargetHenti) => Promise<HasilApi<StatusPwa>>;
}

type Galat = Extract<HasilApi<unknown>, { ok: false }>;

export interface KeluaranSeneschal {
  status: (s: StatusPwa) => void;
  galatStatus: (g: Galat | null) => void;
  tugas: (t: DaftarTugas) => void;
  galatTugas: (g: Galat | null) => void;
  memuat: (b: boolean) => void;
  sibuk: (b: boolean) => void;
  pemberitahuan: (p: { teks: string; nada: Nada } | null) => void;
}

export const PESAN_KENDALI_OK = "Perintah diterima daemon. Status di bawah sudah diperbarui.";

export class AlirSeneschal {
  private nomor = 0;
  private diterapkan = 0;
  private kendaliAktif = false;
  private muatBerjalan = 0;
  private readonly urutTugas = penjagaUrutan();

  constructor(
    private readonly api: ApiSeneschal,
    private readonly keluar: KeluaranSeneschal
  ) {}

  get sibuk(): boolean {
    return this.kendaliAktif;
  }

  private terapkanStatus(n: number, s: StatusPwa): boolean {
    if (n < this.diterapkan) return false;
    this.diterapkan = n;
    this.keluar.status(s);
    this.keluar.galatStatus(null);
    return true;
  }

  async segarkanTugas(): Promise<void> {
    const n = this.urutTugas.mulai();
    const t = await this.api.ambilTugas();
    if (!this.urutTugas.terima(n)) return;
    if (t.ok) {
      this.keluar.tugas(t.data);
      this.keluar.galatTugas(null);
    } else {
      this.keluar.galatTugas(t);
    }
  }

  async muat(): Promise<void> {
    this.muatBerjalan += 1;
    this.keluar.memuat(true);
    const n = ++this.nomor;
    const selamaKendali = this.kendaliAktif;
    try {
      const [s] = await Promise.all([this.api.ambilStatus(), this.segarkanTugas()]);
      // Dimulai selama kendali → mungkin status sebelum aksi: jangan pernah diterapkan.
      if (selamaKendali) return;
      if (s.ok) {
        this.terapkanStatus(n, s.data);
      } else if (n >= this.diterapkan) {
        this.diterapkan = n;
        this.keluar.galatStatus(s);
      }
    } finally {
      this.muatBerjalan -= 1;
      if (this.muatBerjalan === 0) this.keluar.memuat(false);
    }
  }

  /** Satu kendali pada satu waktu; tanpa ulang otomatis. false = ditolak karena kendali lain berjalan. */
  async kirim(aksi: OpKendali, slot?: TargetHenti): Promise<boolean> {
    if (this.kendaliAktif) return false;
    this.kendaliAktif = true;
    this.keluar.sibuk(true);
    this.keluar.pemberitahuan(null);
    let segarkanPenuh = false;
    try {
      const r = await this.api.kirimKendali(aksi, slot);
      // Nomor urut diambil saat jawaban TIBA: lebih baru dari setiap muat yang sudah dimulai.
      const n = ++this.nomor;
      // Jawaban kendali selalu menjadi batas urutan, MESKI tanpa status (galat/JARINGAN/pasti:false tanpa
      // status): muat yang dimulai sebelumnya tidak boleh lagi menimpa (review #24 B1 putaran 2).
      if (n > this.diterapkan) this.diterapkan = n;
      if (r.ok) {
        this.terapkanStatus(n, r.data);
        this.keluar.pemberitahuan({ teks: PESAN_KENDALI_OK, nada: "ok" });
      } else {
        if (r.status) this.terapkanStatus(n, r.status);
        else segarkanPenuh = true;
        this.keluar.pemberitahuan({ teks: pesanKendali(r), nada: "bahaya" });
      }
    } finally {
      this.kendaliAktif = false;
      this.keluar.sibuk(false);
    }
    // Tanpa status dari kendali → baca status baru (dimulai SESUDAH kendali, jadi diterapkan).
    if (segarkanPenuh) void this.muat();
    else void this.segarkanTugas();
    return true;
  }
}
