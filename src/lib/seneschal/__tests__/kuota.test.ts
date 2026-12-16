import { describe, expect, it, vi } from "vitest";

import type { HasilApi } from "@/lib/seneschal/browser";
import type { KuotaPwa } from "@/lib/seneschal/kontrak";
import {
  AlirKuota,
  aturDariView,
  batasAmbang,
  cekAmbang,
  FOKUS_AWAL,
  langkahFokus,
  langkahForm,
  penahan,
  pesanAmbangOk,
  PESAN_AMBANG_TIDAK_PASTI,
  tujuanFokus,
  umurBacaan,
  umurTeks,
  waktuWib,
  type ApiKuota,
  type KeadaanKuota,
} from "@/lib/seneschal/kuota";

const K: KuotaPwa = {
  terbaca: true,
  utilisasiPersen: 71.3,
  resetsAt: "2026-12-14T09:00:00.000Z",
  umurBacaanMs: 1500,
  ambang: 60,
  ambangTersimpan: 60,
  plafon: 80,
  status: "normal",
  jedaManual: false,
  probeSisaHariIni: 20,
  probeMaksHarian: 24,
};

describe("waktuWib", () => {
  it("UTC → Asia/Jakarta (+7) dengan label WIB eksplisit", () => {
    expect(waktuWib("2026-12-14T09:00:00.000Z")).toBe("14 Des 2026 16:00 WIB");
    expect(waktuWib("2026-12-14T00:05:00.000Z")).toBe("14 Des 2026 07:05 WIB");
  });
  it("melewati tengah malam: 17:30 UTC → hari berikutnya 00:30 WIB; pergantian tahun", () => {
    expect(waktuWib("2026-12-31T17:30:00.000Z")).toBe("1 Jan 2027 00:30 WIB");
    expect(waktuWib("2026-05-01T16:59:59.999Z")).toBe("1 Mei 2026 23:59 WIB");
  });
  it("tak sah → ?", () => {
    expect(waktuWib("bukan tanggal")).toBe("?");
  });
});

describe("umurTeks / umurBacaan", () => {
  it.each([
    [0, "baru saja"],
    [4999, "baru saja"],
    [5000, "5 dtk lalu"],
    [59_999, "59 dtk lalu"],
    [60_000, "1 mnt lalu"],
    [120_000, "2 mnt lalu"],
    [3_599_000, "59 mnt lalu"],
    [3_600_000, "1 jam lalu"],
    [86_399_000, "23 jam lalu"],
    [86_400_000, "1 hari lalu"],
    [3 * 86_400_000, "3 hari lalu"],
  ])("%d ms → %s", (ms, teks) => expect(umurTeks(ms)).toBe(teks));
  it("negatif / tak hingga / NaN → ?", () => {
    for (const x of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(umurTeks(x)).toBe("?");
  });
  it("umur dihitung dari waktu bacaan (diterima − umurBacaanMs) terhadap sekarang", () => {
    const diterima = 1_000_000;
    const k = { ...K, umurBacaanMs: 60_000 };
    expect(umurBacaan(k, diterima, diterima)).toBe("1 mnt lalu");
    expect(umurBacaan(k, diterima, diterima + 60_000)).toBe("2 mnt lalu");
    expect(umurBacaan({ ...K, umurBacaanMs: 1500 }, diterima, diterima)).toBe("baru saja");
  });
  it("jam layar tertinggal dari saat diterima (sekarang < diterimaPada): jepit, bukan \"?\"", () => {
    // Bug lama: sekarang diperbarui tiap 15 dtk, diterimaPada = Date.now() lebih baru → selisih negatif → "?".
    expect(umurBacaan({ ...K, umurBacaanMs: 1500 }, 100_000, 90_000)).toBe("baru saja");
    expect(umurBacaan({ ...K, umurBacaanMs: 20_000 }, 100_000, 99_999)).toBe("20 dtk lalu");
    expect(umurBacaan({ ...K, umurBacaanMs: 0 }, 100_000, 100_000 - 14_999)).toBe("baru saja");
  });
  it("\"?\" hanya untuk data tak sah (NaN / umur bacaan negatif)", () => {
    expect(umurBacaan({ ...K, umurBacaanMs: 1500 }, Number.NaN, 100_000)).toBe("?");
    expect(umurBacaan({ ...K, umurBacaanMs: 1500 }, 100_000, Number.NaN)).toBe("?");
    expect(umurBacaan({ ...K, umurBacaanMs: -5000 }, 100_000, 100_000)).toBe("?");
  });
  it("tanpa bacaan → null", () => {
    expect(umurBacaan({ ...K, umurBacaanMs: null, utilisasiPersen: null, resetsAt: null, terbaca: false, status: "tak_terbaca" }, 0, 1)).toBeNull();
  });
});

describe("penahan: manual / ambang / tak terbaca", () => {
  it("normal tanpa jeda → kosong", () => expect(penahan(K)).toEqual([]));
  it("manual saja", () => expect(penahan({ ...K, jedaManual: true }).map((p) => p.kunci)).toEqual(["manual"]));
  it("ambang saja", () => expect(penahan({ ...K, status: "ambang" }).map((p) => p.kunci)).toEqual(["ambang"]));
  it("tak terbaca saja (nada bahaya)", () => {
    const p = penahan({ ...K, terbaca: false, status: "tak_terbaca" });
    expect(p.map((x) => [x.kunci, x.nada])).toEqual([["tak_terbaca", "bahaya"]]);
  });
  it("manual + ambang bersamaan (independen)", () => {
    expect(penahan({ ...K, jedaManual: true, status: "ambang" }).map((p) => p.kunci)).toEqual(["manual", "ambang"]);
  });
});

describe("cekAmbang / batasAmbang", () => {
  it("bilangan bulat 1..plafon", () => {
    expect(cekAmbang("1", 80)).toEqual({ sah: true, nilai: 1 });
    expect(cekAmbang(" 80 ", 80)).toEqual({ sah: true, nilai: 80 });
    for (const t of ["", "0", "81", "60.5", "6e1", "-5", "abc", "1000", "+5"]) expect(cekAmbang(t, 80).sah).toBe(false);
  });
  it("batas = plafon (≤ 100)", () => {
    expect(batasAmbang({ plafon: 80 })).toBe(80);
    expect(batasAmbang({ plafon: 100 })).toBe(100);
  });
});

const tunda = <T,>() => {
  let selesai!: (v: T) => void;
  const p = new Promise<T>((r) => (selesai = r));
  return { p, selesai };
};
const galat = (g: string, x: Record<string, unknown> = {}): HasilApi<KuotaPwa> => ({ ok: false, galat: g, pesan: `pesan ${g}`, ...x });

function dunia(o: { baca?: () => Promise<HasilApi<KuotaPwa>>; kirim?: (a: number) => Promise<HasilApi<KuotaPwa>> } = {}) {
  const log = { baca: 0, kirim: [] as number[], dukung: [] as (boolean | null)[], kuota: [] as KeadaanKuota[], galat: [] as (string | null)[], hasil: [] as ({ teks: string; nada: string } | null)[] };
  const api: ApiKuota = {
    ambilKuota: async () => {
      log.baca++;
      return o.baca ? o.baca() : { ok: true, data: K };
    },
    kirimAmbang: async (a) => {
      log.kirim.push(a);
      return o.kirim ? o.kirim(a) : { ok: true, data: { ...K, ambang: a, ambangTersimpan: a } };
    },
  };
  const alir = new AlirKuota(
    api,
    {
      dukung: (b) => log.dukung.push(b),
      kuota: (k) => log.kuota.push(k),
      galat: (g) => log.galat.push(g ? g.galat : null),
      mengirim: () => {},
      hasil: (h) => log.hasil.push(h),
    },
    () => 5000
  );
  return { alir, log };
}
const giliran = () => new Promise((r) => setTimeout(r, 0));

describe("AlirKuota", () => {
  it("muat sukses: dukung true, kuota + waktu terima", async () => {
    const { alir, log } = dunia();
    await alir.muat();
    expect(log.dukung).toEqual([true]);
    expect(log.kuota).toEqual([{ kuota: K, diterimaPada: 5000 }]);
  });

  it("fallback versi: VERSI_TIDAK_DIDUKUNG → dukung false, polling berhenti (tanpa loop ulang)", async () => {
    const { alir, log } = dunia({ baca: async () => galat("VERSI_TIDAK_DIDUKUNG") });
    await alir.muat();
    await alir.muat();
    await alir.muat();
    expect(log.dukung).toEqual([false]);
    expect(log.baca).toBe(1);
    expect(await alir.atur(70, 80)).toBe(false);
    expect(log.kirim).toEqual([]);
  });

  it("galat lain (daemon mati) → galat ditampilkan, belum tentu tak didukung, polling berlanjut", async () => {
    const { alir, log } = dunia({ baca: async () => galat("TIDAK_AKTIF") });
    await alir.muat();
    await alir.muat();
    expect(log.dukung).toEqual([]);
    expect(log.galat).toEqual(["TIDAK_AKTIF", "TIDAK_AKTIF"]);
    expect(log.baca).toBe(2);
  });

  it("atur sukses: hasil ok, kuota dari jawaban dipakai, lalu dibaca ulang (refresh)", async () => {
    const { alir, log } = dunia();
    expect(await alir.atur(70, 80)).toBe(true);
    await giliran();
    expect(log.kirim).toEqual([70]);
    expect(log.hasil.at(-1)).toEqual({ teks: pesanAmbangOk({ ...K, ambang: 70, ambangTersimpan: 70 }), nada: "ok" });
    expect(log.kuota[0].kuota.ambangTersimpan).toBe(70);
    expect(log.baca).toBe(1);
  });

  it("ambang tak sah / di atas plafon → tidak dikirim", async () => {
    const { alir, log } = dunia();
    for (const a of [0, 81, 60.5]) expect(await alir.atur(a, 80)).toBe(false);
    expect(log.kirim).toEqual([]);
  });

  it("AMBANG_DI_ATAS_PLAFON: pasti, pesan server dipakai; kuota tetap dimuat ulang (ambang tak berubah)", async () => {
    const { alir, log } = dunia({ kirim: async () => galat("AMBANG_DI_ATAS_PLAFON", { pasti: true }) });
    await alir.atur(79, 80);
    await giliran();
    expect(log.hasil.at(-1)).toEqual({ teks: "pesan AMBANG_DI_ATAS_PLAFON", nada: "perhatian" });
    expect(log.baca).toBe(1); // muat ulang sesudah galat pasti tetap dijalankan (refresh), tidak mengubah ambang
  });

  it("hasil tidak pasti: pesan + peringatan, kuota dari server dipakai, tidak diulang", async () => {
    const { alir, log } = dunia({ kirim: async () => galat("BATAS_WAKTU", { pasti: false, kuota: K }) });
    await alir.atur(70, 80);
    await giliran();
    expect(log.kirim).toEqual([70]);
    expect(log.hasil.at(-1)?.teks).toContain(PESAN_AMBANG_TIDAK_PASTI);
    expect(log.kuota).toEqual([{ kuota: K, diterimaPada: 5000 }]);
    expect(log.baca).toBe(0);
  });

  it("atur → VERSI_TIDAK_DIDUKUNG: dukung false dan tidak membaca ulang", async () => {
    const { alir, log } = dunia({ kirim: async () => galat("VERSI_TIDAK_DIDUKUNG") });
    await alir.atur(70, 80);
    await giliran();
    expect(log.dukung).toEqual([false]);
    expect(log.baca).toBe(0);
  });

  it("satu pengiriman pada satu waktu", async () => {
    const t = tunda<HasilApi<KuotaPwa>>();
    const { alir, log } = dunia({ kirim: () => t.p });
    const a = alir.atur(70, 80);
    expect(await alir.atur(71, 80)).toBe(false);
    t.selesai({ ok: true, data: K });
    await a;
    expect(log.kirim).toEqual([70]);
  });

  it("bacaan lama yang tiba sesudah jawaban atur ambang tidak menimpa keadaan baru", async () => {
    const lama = tunda<HasilApi<KuotaPwa>>();
    const baru = { ...K, ambang: 70, ambangTersimpan: 70 };
    let n = 0;
    const { alir, log } = dunia({ baca: () => (n++ === 0 ? lama.p : Promise.resolve({ ok: true, data: baru })), kirim: async () => ({ ok: true, data: baru }) });
    const baca = alir.muat(); // mulai lebih dulu, tiba terakhir
    await alir.atur(70, 80);
    lama.selesai({ ok: true, data: K });
    await baca;
    await giliran();
    expect(log.kuota.every((k) => k.kuota.ambang === 70)).toBe(true);
  });
});

describe("U12/U13: klasifikasi hasil tidak pasti (baca ulang, tanpa ulang kirim)", () => {
  const kasus: [string, string, Record<string, unknown>][] = [
    ["HTTP_5xx", "HTTP_500", {}],
    ["HTTP_502", "HTTP_502", {}],
    ["HTTP_200 (jawaban tak terbaca)", "HTTP_200", {}],
    ["JARINGAN", "JARINGAN", {}],
    ["JAWABAN_TIDAK_VALID", "JAWABAN_TIDAK_VALID", {}],
    ["pasti:false", "APA_SAJA", { pasti: false }],
  ];
  for (const [nama, kode, x] of kasus) {
    it(`${nama} → tidak pasti: peringatan, kuota dibaca ulang tepat sekali, kirim tidak diulang`, async () => {
      const { alir, log } = dunia({ kirim: async () => galat(kode, x) });
      await alir.atur(70, 80);
      await giliran();
      expect(log.kirim).toEqual([70]);
      expect(log.baca).toBe(1);
      expect(log.hasil.at(-1)).toEqual({ teks: `pesan ${kode} ${PESAN_AMBANG_TIDAK_PASTI}`, nada: "perhatian" });
    });
  }
  it("HTTP_4xx / HTTP_2xx selain 200 / HTTP_5 digit: bukan tidak pasti (nada bahaya, tanpa peringatan)", async () => {
    for (const kode of ["HTTP_400", "HTTP_403", "HTTP_201", "HTTP_5000"]) {
      const { alir, log } = dunia({ kirim: async () => galat(kode) });
      await alir.atur(70, 80);
      await giliran();
      expect(log.hasil.at(-1)).toEqual({ teks: `pesan ${kode}`, nada: "bahaya" });
    }
  });
  it("tidak pasti dengan kuota dari server: dipakai, tanpa baca ulang", async () => {
    const { alir, log } = dunia({ kirim: async () => galat("HTTP_503", { kuota: K }) });
    await alir.atur(70, 80);
    await giliran();
    expect(log.kuota).toEqual([{ kuota: K, diterimaPada: 5000 }]);
    expect(log.baca).toBe(0);
  });
});

describe("P2: konfirmasi wajib (langkahForm)", () => {
  const ctx = { plafon: 80, mengirim: false };
  const awal = { nilai: "", konfirmasi: false };
  const ketik = (s: typeof awal, n: string) => langkahForm(s, { tipe: "ketik", nilai: n }, ctx).form;

  it("alur lengkap: ketik → ajukan → ya → tepat satu kirim", () => {
    let s = ketik(awal, "70");
    expect(langkahForm(s, { tipe: "ya" }, ctx).kirim).toBeNull(); // Ya tanpa konfirmasi tak mengirim
    const a = langkahForm(s, { tipe: "ajukan" }, ctx);
    expect(a).toEqual({ form: { nilai: "70", konfirmasi: true }, kirim: null }); // Ubah… hanya membuka konfirmasi
    s = a.form;
    const y = langkahForm(s, { tipe: "ya" }, ctx);
    expect(y).toEqual({ form: { nilai: "70", konfirmasi: false }, kirim: 70 });
    expect(langkahForm(y.form, { tipe: "ya" }, ctx).kirim).toBeNull(); // tak dobel
  });
  it("hanya aksi ya yang pernah menghasilkan kirim", () => {
    for (const nilai of ["", "70", "0", "81", "x"]) for (const konfirmasi of [false, true])
      for (const tipe of ["ketik", "ajukan", "batal", "selaras"] as const)
        expect(langkahForm({ nilai, konfirmasi }, tipe === "ketik" ? { tipe, nilai: "70" } : { tipe }, ctx).kirim).toBeNull();
  });
  it("tak sah atau sedang mengirim: ajukan tidak membuka konfirmasi, ya tidak mengirim", () => {
    for (const n of ["", "0", "81", "7.5"]) expect(langkahForm({ nilai: n, konfirmasi: false }, { tipe: "ajukan" }, ctx).form.konfirmasi).toBe(false);
    expect(langkahForm({ nilai: "70", konfirmasi: false }, { tipe: "ajukan" }, { ...ctx, mengirim: true }).form.konfirmasi).toBe(false);
    expect(langkahForm({ nilai: "70", konfirmasi: true }, { tipe: "ya" }, { ...ctx, mengirim: true }).kirim).toBeNull();
  });
  it("batal menutup konfirmasi tanpa kirim; mengetik menutupnya juga", () => {
    const s = { nilai: "70", konfirmasi: true };
    expect(langkahForm(s, { tipe: "batal" }, ctx)).toEqual({ form: { nilai: "70", konfirmasi: false }, kirim: null });
    expect(ketik(s, "71").konfirmasi).toBe(false);
  });
  it("kunci form: konfirmasi terbuka lalu plafon turun (nilai tak sah) → selaras menutup, form bisa diedit; ya tak mengirim", () => {
    const s = { nilai: "70", konfirmasi: true };
    const turun = { plafon: 60, mengirim: false };
    expect(langkahForm(s, { tipe: "ya" }, turun).kirim).toBeNull();
    const r = langkahForm(s, { tipe: "selaras" }, turun);
    expect(r.form).toEqual({ nilai: "70", konfirmasi: false });
    // konfirmasi yang masih sah tidak ditutup
    expect(langkahForm(s, { tipe: "selaras" }, ctx).form).toBe(s);
  });
});

describe("V1: plafon dari view ke pengiriman", () => {
  it("plafon dari keadaan terkini (dibatasi 100) diteruskan ke alir.atur", async () => {
    const atur = vi.fn(async () => true);
    expect(await aturDariView({ atur }, { kuota: { ...K, plafon: 80 }, diterimaPada: 1 }, 70)).toBe(true);
    expect(atur).toHaveBeenLastCalledWith(70, 80);
    await aturDariView({ atur }, { kuota: { ...K, plafon: 100 }, diterimaPada: 1 }, 90);
    expect(atur).toHaveBeenLastCalledWith(90, 100);
  });
  it("tanpa keadaan → tidak mengirim", async () => {
    const atur = vi.fn(async () => true);
    expect(await aturDariView({ atur }, null, 70)).toBe(false);
    expect(atur).not.toHaveBeenCalled();
  });
  it("end-to-end dengan AlirKuota: di atas plafon keadaan tidak dikirim, sama dengan plafon dikirim", async () => {
    const { alir, log } = dunia();
    const e = { kuota: { ...K, plafon: 80 }, diterimaPada: 1 };
    expect(await aturDariView(alir, e, 81)).toBe(false);
    expect(await aturDariView(alir, e, 80)).toBe(true);
    expect(log.kirim).toEqual([80]);
  });
});

describe("AlirKuota: urutan keluaran dan nomor bacaan saat kirim", () => {
  /** Satu log berurutan untuk semua keluaran, supaya urutan antar-keluaran ikut diperiksa. */
  function urutan(o: { baca: () => Promise<HasilApi<KuotaPwa>>; kirim: (a: number) => Promise<HasilApi<KuotaPwa>> }) {
    const log: string[] = [];
    const alir = new AlirKuota(
      { ambilKuota: o.baca, kirimAmbang: o.kirim },
      {
        dukung: (b) => log.push(`dukung:${b}`),
        kuota: (k) => log.push(`kuota:${k.kuota.ambangTersimpan}`),
        galat: (g) => log.push(`galat:${g ? g.galat : null}`),
        mengirim: (b) => log.push(`mengirim:${b}`),
        hasil: (h) => log.push(`hasil:${h ? h.nada : null}`),
      },
      () => 5000
    );
    return { alir, log };
  }
  const baru = { ...K, ambang: 70, ambangTersimpan: 70 };

  it("urutan keluaran sukses: mengirim(true) → hasil(null) → kuota baru → hasil ok → mengirim(false) → bacaan ulang", async () => {
    const { alir, log } = urutan({ baca: async () => ({ ok: true, data: baru }), kirim: async () => ({ ok: true, data: baru }) });
    await alir.atur(70, 80);
    await giliran();
    expect(log).toEqual([
      "mengirim:true",
      "hasil:null",
      "dukung:true",
      "kuota:70",
      "galat:null",
      "hasil:ok",
      "mengirim:false",
      "dukung:true",
      "kuota:70",
      "galat:null",
    ]);
  });

  it("bacaan yang MULAI saat kirim berjalan dan tiba SESUDAH jawaban kirim (data lama) tidak menimpa ambang baru", async () => {
    const kirim = tunda<HasilApi<KuotaPwa>>();
    const bacaan = tunda<HasilApi<KuotaPwa>>();
    let n = 0;
    // Bacaan ulang otomatis sesudah sukses sengaja menggantung: hanya penjaga nomor yang boleh menolak bacaan lama.
    const { alir, log } = urutan({ baca: () => (n++ === 0 ? bacaan.p : new Promise<HasilApi<KuotaPwa>>(() => {})), kirim: () => kirim.p });
    const a = alir.atur(70, 80);
    const b = alir.muat(); // dimulai SESUDAH kirim dimulai
    kirim.selesai({ ok: true, data: baru });
    await a;
    bacaan.selesai({ ok: true, data: K }); // data lama (ambang 60) tiba paling akhir
    await b;
    await giliran();
    expect(log.filter((x) => x.startsWith("kuota:"))).not.toContain("kuota:60");
    expect(log.filter((x) => x.startsWith("kuota:")).at(-1)).toBe("kuota:70");
  });

  it("bacaan yang mulai saat kirim dan tiba SEBELUM jawaban kirim diterima, lalu jawaban kirim menang", async () => {
    const kirim = tunda<HasilApi<KuotaPwa>>();
    const { alir, log } = urutan({ baca: async () => ({ ok: true, data: K }), kirim: () => kirim.p });
    const a = alir.atur(70, 80);
    await alir.muat();
    kirim.selesai({ ok: true, data: baru });
    await a;
    await giliran();
    const kuotas = log.filter((x) => x.startsWith("kuota:"));
    expect(kuotas.slice(0, 2)).toEqual(["kuota:60", "kuota:70"]);
  });

  it("jawaban kirim yang tiba lebih lambat dari bacaan ulang berikutnya: bacaan lebih baru tetap menang", async () => {
    const lama = tunda<HasilApi<KuotaPwa>>();
    const { alir, log } = urutan({ baca: async () => ({ ok: true, data: baru }), kirim: () => lama.p });
    const a = alir.atur(70, 80);
    lama.selesai({ ok: true, data: baru });
    await a;
    await alir.muat();
    expect(log.filter((x) => x.startsWith("kuota:")).every((x) => x === "kuota:70")).toBe(true);
  });
});

describe("langkahFokus / tujuanFokus (urutan fokus form ambang)", () => {
  const jalan = (langkah: { konfirmasi: boolean; mengirim: boolean }[]) => {
    let s = FOKUS_AWAL;
    return langkah.map((k) => {
      const r = langkahFokus(s, k);
      s = r.keadaan;
      return r.fokus;
    });
  };
  const T = true;
  const F = false;
  it("tanpa konfirmasi tidak pernah memindahkan fokus", () => {
    expect(jalan([{ konfirmasi: F, mengirim: F }, { konfirmasi: F, mengirim: F }])).toEqual([null, null]);
    expect(jalan([{ konfirmasi: F, mengirim: T }, { konfirmasi: F, mengirim: F }])).toEqual([null, null]);
  });
  it("konfirmasi terbuka: fokus ke grup sekali saja (render ulang tidak mencurinya lagi)", () => {
    expect(jalan([{ konfirmasi: T, mengirim: F }, { konfirmasi: T, mengirim: F }, { konfirmasi: T, mengirim: T }])).toEqual(["grup", null, null]);
  });
  it("Batal: konfirmasi tertutup tanpa kirim → pulih langsung", () => {
    expect(jalan([{ konfirmasi: T, mengirim: F }, { konfirmasi: F, mengirim: F }, { konfirmasi: F, mengirim: F }])).toEqual(["grup", "pulih", null]);
  });
  it("Ya: pulih ditunda selama mengirim, terjadi tepat sekali begitu selesai", () => {
    expect(
      jalan([
        { konfirmasi: T, mengirim: F },
        { konfirmasi: F, mengirim: T },
        { konfirmasi: F, mengirim: T },
        { konfirmasi: F, mengirim: F },
        { konfirmasi: F, mengirim: F },
      ])
    ).toEqual(["grup", null, null, "pulih", null]);
  });
  it("konfirmasi dibuka lagi saat pulih masih tertunda: fokus ke grup baru, pulih lama dibatalkan", () => {
    expect(
      jalan([
        { konfirmasi: T, mengirim: F },
        { konfirmasi: F, mengirim: T },
        { konfirmasi: T, mengirim: T },
        { konfirmasi: T, mengirim: F },
        { konfirmasi: T, mengirim: F },
      ])
    ).toEqual(["grup", null, "grup", null, null]);
  });
  it("tujuan: sesudah Ya (ada kirim) ke tombol Ubah… (bukan input → tanpa keyboard layar); selain itu ke input", () => {
    expect(tujuanFokus(70)).toBe("tombol");
    expect(tujuanFokus(1)).toBe("tombol");
    expect(tujuanFokus(null)).toBe("input");
    const ctx = { plafon: 80, mengirim: false };
    const buka = langkahForm({ nilai: "70", konfirmasi: false }, { tipe: "ajukan" }, ctx);
    expect(tujuanFokus(buka.kirim)).toBe("input");
    expect(tujuanFokus(langkahForm(buka.form, { tipe: "batal" }, ctx).kirim)).toBe("input");
    expect(tujuanFokus(langkahForm(buka.form, { tipe: "ya" }, ctx).kirim)).toBe("tombol");
  });
});
