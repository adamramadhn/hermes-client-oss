import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ArahanPanel, type PropsArahan } from "@/components/seneschal/arahan-panel";
import { SeneschalPanel, type PropsPanel } from "@/components/seneschal/seneschal-panel";
import type { HasilApi } from "@/lib/seneschal/browser";
import {
  AlirArahan,
  bacaDraf,
  barisArahan,
  hitungArahan,
  KUNCI_PENYIMPANAN,
  kunciBaru,
  normalBaris,
  PESAN_TIDAK_PASTI,
  type ApiArahan,
  type Penyimpanan,
} from "@/lib/seneschal/arahan";
import { RE_KUNCI_ARAHAN, type ArahanPwa, type HasilArahanPwa } from "@/lib/seneschal/kontrak";

const WAKTU = "2026-12-10T01:02:03.004Z";
const A = (o: Partial<ArahanPwa> = {}): ArahanPwa => ({ id: "P-3", status: "baru", kode: null, dibuat: WAKTU, task: null, ...o });

class MemoriPenyimpanan implements Penyimpanan {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
const rusak: Penyimpanan = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceeded");
  },
  removeItem: () => {
    throw new Error("x");
  },
};

function dunia(o: { kirim?: (teks: string, kunci: string) => Promise<HasilApi<HasilArahanPwa>>; ambil?: () => Promise<HasilApi<ArahanPwa[]>>; simpan?: Penyimpanan | null; awalan?: string } = {}) {
  let nKunci = 0;
  const panggilan: { teks: string; kunci: string }[] = [];
  let ambil = 0;
  const api: ApiArahan = {
    ambilArahan: async () => {
      ambil++;
      return o.ambil ? o.ambil() : { ok: true, data: [A({ id: "P-1" })] };
    },
    kirimArahan: async (teks, kunci) => {
      panggilan.push({ teks, kunci });
      return o.kirim ? o.kirim(teks, kunci) : { ok: true, data: { permintaan: "P-7", status: "baru" } };
    },
  };
  const k = {
    dukung: [] as (boolean | null)[],
    daftar: [] as ArahanPwa[][],
    galat: [] as unknown[],
    draf: [] as string[],
    mengirim: [] as boolean[],
    hasil: [] as ({ teks: string; nada: string } | null)[],
  };
  const simpan = o.simpan === undefined ? new MemoriPenyimpanan() : o.simpan;
  const alir = new AlirArahan(
    api,
    {
      dukung: (b) => k.dukung.push(b),
      daftar: (d) => k.daftar.push(d),
      galatDaftar: (g) => k.galat.push(g),
      draf: (d) => k.draf.push(d.teks),
      mengirim: (b) => k.mengirim.push(b),
      hasil: (h) => k.hasil.push(h),
    },
    simpan,
    () => `kunci_${o.awalan ?? "uji"}_${String(++nKunci).padStart(8, "0")}`
  );
  return { alir, panggilan, k, simpan, ambil: () => ambil };
}
const tunggu = () => new Promise((r) => setTimeout(r, 0));

describe("logika arahan", () => {
  it("hitungArahan: byte terkode JSON sesudah NFC; kosong/kebesaran/karakter; CRLF → LF", () => {
    expect(hitungArahan("")).toMatchObject({ ukuran: 0, sisa: 3000, sah: false, alasan: "kosong" });
    expect(hitungArahan("é😀")).toEqual({ ukuran: 6, sisa: 2994, sah: true, alasan: null });
    expect(hitungArahan("a\r\nb")).toMatchObject({ ukuran: 4, sah: true }); // "a\nb" terkode = 4 byte
    expect(hitungArahan("a".repeat(3001))).toMatchObject({ sisa: -1, sah: false, alasan: "kebesaran" });
    expect(hitungArahan("a\u0000b")).toMatchObject({ sah: false, alasan: "karakter" });
    expect(normalBaris("a\r\nb\rc")).toBe("a\nb\nc");
  });

  it("kunciBaru: 22 karakter base64url, lolos RE_KUNCI_ARAHAN, acak", () => {
    const k = kunciBaru();
    expect(k).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(RE_KUNCI_ARAHAN.test(k)).toBe(true);
    expect(kunciBaru()).not.toBe(k);
    expect(kunciBaru((b) => b.fill(255))).toBe("_____________________w");
  });

  it("barisArahan: label Indonesia, kode dijelaskan (termasuk CAIRN_4xx), task hanya bila ada, waktu", () => {
    expect(barisArahan(A())).toMatchObject({ id: "P-3", status: "Menunggu perencana", nada: "netral", kode: null, task: null });
    expect(barisArahan(A({ status: "diterapkan", task: "T-40" }))).toMatchObject({ status: "Task disusun — setujui di /ledger", task: "T-40" });
    expect(barisArahan(A({ status: "gagal", kode: "RENCANA_SENSITIF_TIDAK_DITANDAI" })).kode).toMatchObject({ dikenal: true, teks: expect.stringContaining("sensitif") });
    expect(barisArahan(A({ status: "gagal", kode: "CAIRN_422" })).kode?.teks).toBe("Cairn menolak penerapan rencana (HTTP 422)");
    expect(barisArahan(A({ status: "gagal", kode: "PERENCANA_GAGAL_BERULANG:KELUAR_NON_NOL" })).kode?.teks).toContain("perencana gagal berulang");
    expect(barisArahan(A({ status: "dibatalkan" })).status).toBe("Dibatalkan");
  });
});

describe("AlirArahan", () => {
  it("draf disimpan tiap ubah dan dipulihkan (layar HP mati); sukses → draf dihapus, kunci baru, pesan P-n", async () => {
    const w = dunia();
    w.alir.ubah("tambah\r\nfitur");
    expect(bacaDraf(w.simpan)).toEqual({ teks: "tambah\nfitur", kunci: "kunci_uji_00000001", dicoba: false });
    // Muat ulang halaman: draf yang sama (teks + kunci).
    const w2 = dunia({ simpan: w.simpan, awalan: "dua" });
    expect(w2.alir.draf).toEqual({ teks: "tambah\nfitur", kunci: "kunci_uji_00000001", dicoba: false });
    expect(await w2.alir.kirim()).toBe(true);
    expect(w2.panggilan).toEqual([{ teks: "tambah\nfitur", kunci: "kunci_uji_00000001" }]);
    expect(w2.k.hasil.at(-1)).toEqual({ teks: "P-7 diterima — perencana akan menyusun task; setujui kartunya di /ledger.", nada: "ok" });
    expect(w2.simpan?.getItem(KUNCI_PENYIMPANAN)).toBeNull();
    expect(w2.alir.draf.teks).toBe("");
    expect(w2.alir.draf.kunci).toBe("kunci_dua_00000001");
    expect(w2.k.mengirim).toEqual([true, false]);
    await tunggu();
    expect(w2.ambil()).toBe(1); // daftar dibaca ulang sesudah sukses
  });

  it("tidak pasti → TIDAK diulang otomatis; daftar dari jawaban server; kirim manual memakai kunci SAMA", async () => {
    let n = 0;
    const w = dunia({
      kirim: async () =>
        ++n === 1
          ? { ok: false, galat: "BATAS_WAKTU", pesan: "Daemon belum selesai.", pasti: false, arahan: [A({ id: "P-9" })] }
          : { ok: true, data: { permintaan: "P-9", status: "baru" } },
    });
    w.alir.ubah("arahan");
    await w.alir.kirim();
    await tunggu();
    expect(w.panggilan).toHaveLength(1);
    expect(w.k.hasil.at(-1)).toEqual({ teks: `Daemon belum selesai. ${PESAN_TIDAK_PASTI}`, nada: "perhatian" });
    expect(w.k.daftar.at(-1)).toEqual([A({ id: "P-9" })]);
    expect(w.ambil()).toBe(0);
    expect(bacaDraf(w.simpan)).toEqual({ teks: "arahan", kunci: "kunci_uji_00000001", dicoba: true });
    await w.alir.kirim();
    expect(w.panggilan.map((p) => p.kunci)).toEqual(["kunci_uji_00000001", "kunci_uji_00000001"]);
  });

  it("teks diubah sesudah percobaan → kunci baru; JARINGAN/HTTP 5xx diperlakukan tidak pasti (daftar dibaca ulang)", async () => {
    const w = dunia({ kirim: async () => ({ ok: false, galat: "JARINGAN", pesan: "Server PWA tak terjangkau." }) });
    w.alir.ubah("a");
    await w.alir.kirim();
    await tunggu();
    expect(w.k.hasil.at(-1)?.nada).toBe("perhatian");
    expect(w.ambil()).toBe(1);
    w.alir.ubah("a lagi");
    expect(w.alir.draf).toEqual({ teks: "a lagi", kunci: "kunci_uji_00000002", dicoba: false });
  });

  it("ANTREAN_ARAHAN_PENUH → pasti gagal: draf + kunci dipertahankan, pesan 'perhatian', daftar dibaca ulang; kirim lagi = kunci sama", async () => {
    let n = 0;
    const pesan = "Terlalu banyak arahan menunggu perencana; tunggu sampai diproses.";
    const w = dunia({
      kirim: async () =>
        ++n === 1 ? { ok: false, galat: "ANTREAN_ARAHAN_PENUH", pesan, pasti: true } : { ok: true, data: { permintaan: "P-4", status: "baru" } },
    });
    w.alir.ubah("arahan penting");
    await w.alir.kirim();
    await tunggu();
    expect(w.k.hasil.at(-1)).toEqual({ teks: pesan, nada: "perhatian" });
    expect(w.alir.draf).toEqual({ teks: "arahan penting", kunci: "kunci_uji_00000001", dicoba: true });
    expect(bacaDraf(w.simpan)).toEqual({ teks: "arahan penting", kunci: "kunci_uji_00000001", dicoba: true });
    expect(w.ambil()).toBe(1);
    await w.alir.kirim();
    expect(w.panggilan.map((p) => p.kunci)).toEqual(["kunci_uji_00000001", "kunci_uji_00000001"]);
    expect(barisArahan(A({ status: "gagal", kode: "ANTREAN_ARAHAN_PENUH" })).kode).toMatchObject({ dikenal: true, teks: expect.stringContaining("menunggu perencana") });
  });

  it("KUNCI_BENTROK → kunci baru, draf dipertahankan; galat pasti lain → pesan bahaya, kunci tetap", async () => {
    const w = dunia({ kirim: async () => ({ ok: false, galat: "KUNCI_BENTROK", pesan: "Kunci arahan sudah dipakai.", pasti: true }) });
    w.alir.ubah("x");
    await w.alir.kirim();
    expect(w.alir.draf).toEqual({ teks: "x", kunci: "kunci_uji_00000002", dicoba: false });
    expect(w.k.hasil.at(-1)).toEqual({ teks: "Kunci arahan sudah dipakai.", nada: "bahaya" });
    const w2 = dunia({ kirim: async () => ({ ok: false, galat: "LAJU_TERLAMPAUI", pesan: "Tunggu.", pasti: true }) });
    w2.alir.ubah("x");
    await w2.alir.kirim();
    expect(w2.alir.draf.kunci).toBe("kunci_uji_00000001");
    expect(w2.k.hasil.at(-1)?.nada).toBe("bahaya");
  });

  it("tak dikirim saat kosong/kebesaran/sedang mengirim", async () => {
    let lepas: (v: HasilApi<HasilArahanPwa>) => void = () => {};
    const w = dunia({ kirim: () => new Promise((r) => (lepas = r)) });
    expect(await w.alir.kirim()).toBe(false);
    w.alir.ubah("a".repeat(3001));
    expect(await w.alir.kirim()).toBe(false);
    w.alir.ubah("ok");
    const p = w.alir.kirim();
    expect(await w.alir.kirim()).toBe(false);
    lepas({ ok: true, data: { permintaan: "P-1", status: "baru" } });
    await p;
    expect(w.panggilan).toHaveLength(1);
  });

  it("daemon lama (VERSI_TIDAK_DIDUKUNG) → dukung false; galat lain → galatDaftar; sukses → dukung true", async () => {
    const lama = dunia({ ambil: async () => ({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG", pesan: "x", pasti: true }) });
    await lama.alir.muat();
    expect(lama.k.dukung).toEqual([false]);
    const mati = dunia({ ambil: async () => ({ ok: false, galat: "TIDAK_AKTIF", pesan: "Seneschal belum aktif" }) });
    await mati.alir.muat();
    expect(mati.k.dukung).toEqual([]);
    expect(mati.k.galat).toHaveLength(1);
    const baru = dunia();
    await baru.alir.muat();
    expect(baru.k.dukung).toEqual([true]);
    expect(baru.k.daftar).toEqual([[A({ id: "P-1" })]]);
  });

  it("review #30 S2: JAWABAN_TIDAK_VALID/HTTP_200 = tidak pasti (perhatian, daftar dibaca ulang, kunci tetap)", async () => {
    for (const galat of ["JAWABAN_TIDAK_VALID", "HTTP_200"]) {
      const w = dunia({ kirim: async () => ({ ok: false, galat, pesan: "Jawaban server tidak sesuai kontrak." }) });
      w.alir.ubah("a");
      await w.alir.kirim();
      await tunggu();
      expect(w.k.hasil.at(-1)?.nada).toBe("perhatian");
      expect(w.ambil()).toBe(1);
      expect(w.alir.draf.kunci).toBe("kunci_uji_00000001");
    }
  });

  it("review #30 C1: daemon lama terdeteksi → muat berikutnya tidak memanggil daemon lagi", async () => {
    const lama = dunia({ ambil: async () => ({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG", pesan: "x", pasti: true }) });
    await lama.alir.muat();
    await lama.alir.muat();
    await lama.alir.muat();
    expect(lama.ambil()).toBe(1);
  });

  it("localStorage melempar (mode privat/diblokir) → alur tetap jalan tanpa draf tersimpan", async () => {
    const w = dunia({ simpan: rusak });
    w.alir.ubah("x");
    expect(await w.alir.kirim()).toBe(true);
    expect(w.panggilan).toHaveLength(1);
    expect(bacaDraf(rusak)).toBeNull();
    const s = new MemoriPenyimpanan();
    s.setItem(KUNCI_PENYIMPANAN, '{"teks":1}');
    expect(bacaDraf(s)).toBeNull();
    s.setItem(KUNCI_PENYIMPANAN, "bukan json");
    expect(bacaDraf(s)).toBeNull();
  });
});

const props = (o: Partial<PropsArahan> = {}): PropsArahan => ({
  dukung: true,
  teks: "",
  hitung: hitungArahan(""),
  mengirim: false,
  hasil: null,
  daftar: [],
  galatDaftar: null,
  onUbah: () => {},
  onKirim: () => {},
  ...o,
});
const html = (o: Partial<PropsArahan> = {}) => renderToStaticMarkup(createElement(ArahanPanel, props(o)));
const tombolMati = (h: string) => /<button[^>]*data-testid="arahan-kirim"[^>]* disabled=""/.test(h) || /<button[^>]* disabled=""[^>]*data-testid="arahan-kirim"/.test(h);

describe("ArahanPanel (SSR)", () => {
  it("textarea + penghitung byte/sisa + tombol Kirim; nonaktif saat kosong/kebesaran/mengirim", () => {
    const kosong = html();
    expect(kosong).toContain('data-testid="arahan-teks"');
    expect(kosong).toContain("0/3000 byte · sisa 3000");
    expect(tombolMati(kosong)).toBe(true);
    const sah = html({ teks: "tambah fitur", hitung: hitungArahan("tambah fitur") });
    expect(tombolMati(sah)).toBe(false);
    expect(sah).toContain("12/3000 byte · sisa 2988");
    const besar = "a".repeat(3005);
    const h = html({ teks: besar, hitung: hitungArahan(besar) });
    expect(tombolMati(h)).toBe(true);
    expect(h).toContain("sisa -5 · Terlalu panjang");
    const kirim = html({ teks: "x", hitung: hitungArahan("x"), mengirim: true });
    expect(tombolMati(kirim)).toBe(true);
    expect(kirim).toContain("Mengirim…");
  });

  it("review #30 S3: dukungan belum diketahui + galat muat pertama → galat ditampilkan (bukan kosong)", () => {
    const h = html({ dukung: null, galatDaftar: { galat: "TIDAK_AKTIF", pesan: "Seneschal belum aktif" } });
    expect(h).toContain("Dukungan arahan belum diketahui");
    expect(h).toContain("Seneschal belum aktif");
    expect(h).not.toContain("arahan-teks");
  });

  it("daemon lama → kotak disembunyikan, teks 'daemon belum mendukung arahan'", () => {
    const h = html({ dukung: false });
    expect(h).toContain("Daemon belum mendukung arahan");
    expect(h).not.toContain("arahan-teks");
  });

  it("daftar: P-n · status · kode · tautan /ledger bila task ada; konfirmasi sukses", () => {
    const h = html({
      daftar: [A({ id: "P-2", status: "diterapkan", task: "T-40" }), A({ id: "P-1", status: "gagal", kode: "RENCANA_TIDAK_ADA" })],
      hasil: { teks: "P-2 diterima — perencana akan menyusun task; setujui kartunya di /ledger.", nada: "ok" },
    });
    expect(h).toContain('data-testid="arahan-P-2"');
    expect(h).toMatch(/data-testid="arahan-ke-ledger"[^>]*href="\/ledger">T-40: setujui kartu spec &amp; kontrak di \/ledger/);
    expect(h).toContain("perencana tidak menghasilkan rencana");
    expect(h).toContain("RENCANA_TIDAK_ADA");
    expect(h.match(/arahan-ke-ledger/g)).toHaveLength(1);
    expect(h).toContain("P-2 diterima — perencana akan menyusun task");
  });

  it("SeneschalPanel menampilkan bagian 'Arahan baru' hanya bila prop arahan ada", () => {
    const dasar: PropsPanel = {
      status: null,
      galatStatus: null,
      tugas: null,
      galatTugas: null,
      memuat: false,
      sibuk: false,
      alur: { tahap: "diam" },
      pemberitahuan: null,
      onJeda: () => {},
      onLanjut: () => {},
      onLangkah: () => {},
    };
    expect(renderToStaticMarkup(createElement(SeneschalPanel, dasar))).not.toContain("Arahan baru");
    const h = renderToStaticMarkup(createElement(SeneschalPanel, { ...dasar, arahan: props() }));
    expect(h).toContain("Arahan baru");
    expect(h).toContain('data-testid="arahan-baru"');
  });
});
