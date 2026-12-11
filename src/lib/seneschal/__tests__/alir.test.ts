import { describe, expect, it } from "vitest";

import { AlirSeneschal, PESAN_KENDALI_OK, type ApiSeneschal, type KeluaranSeneschal } from "@/lib/seneschal/alir";
import type { HasilApi } from "@/lib/seneschal/browser";
import type { StatusPwa, TugasPwa } from "@/lib/seneschal/kontrak";
import { jalankanFokus, lanjutkanFokus, type BisaFokus } from "@/lib/seneschal/tampilan";

const status = (sisa: number, terjeda = false): StatusPwa => ({
  jeda: terjeda ? { terjeda: true, sebab: "DIJEDA" } : { terjeda: false, sebab: null },
  harian: { maks: 20, sisa, alasan: null },
  slot: [
    { slot: "p1", jenis: "pekerja", sesi: null },
    { slot: "p2", jenis: "pekerja", sesi: null },
    { slot: "rev", jenis: "reviewer", sesi: null },
    { slot: "plan", jenis: "perencana", sesi: null },
  ],
  anomaliSlot: false,
  waktu: "2026-12-08T01:02:03.004Z",
});
const LAMA = status(10, false); // sebelum aksi
const BARU = status(10, true); // jawaban kendali "jeda"

function tunda<T>() {
  let selesai!: (v: T) => void;
  const p = new Promise<T>((r) => (selesai = r));
  return { p, selesai };
}
const giliran = () => new Promise((r) => setTimeout(r, 0));

/** Api tiruan: setiap panggilan mengembalikan promise yang diselesaikan tes. */
function api() {
  const statusAntre: ReturnType<typeof tunda<HasilApi<StatusPwa>>>[] = [];
  const kendaliAntre: ReturnType<typeof tunda<HasilApi<StatusPwa>>>[] = [];
  const a: ApiSeneschal = {
    ambilStatus: () => {
      const t = tunda<HasilApi<StatusPwa>>();
      statusAntre.push(t);
      return t.p;
    },
    ambilTugas: async () => ({ ok: true, data: { tugas: [] as TugasPwa[], versi: 2 as const } }),
    kirimKendali: () => {
      const t = tunda<HasilApi<StatusPwa>>();
      kendaliAntre.push(t);
      return t.p;
    },
  };
  return { a, statusAntre, kendaliAntre };
}

function keluaran() {
  const log = { status: [] as StatusPwa[], memuat: [] as boolean[], sibuk: [] as boolean[], pemberitahuan: [] as (string | null)[] };
  const k: KeluaranSeneschal = {
    status: (s) => log.status.push(s),
    galatStatus: () => {},
    tugas: () => {},
    galatTugas: () => {},
    memuat: (b) => log.memuat.push(b),
    sibuk: (b) => log.sibuk.push(b),
    pemberitahuan: (p) => log.pemberitahuan.push(p?.teks ?? null),
  };
  return { k, log };
}
const akhir = (log: { status: StatusPwa[] }) => log.status[log.status.length - 1];

describe("urutan status halaman /seneschal (review #24 B1/B2)", () => {
  it("polling DIMULAI selama kendali dan tiba SEBELUM jawaban kendali: tidak pernah diterapkan; akhir = status kendali", async () => {
    const { a, statusAntre, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const kendali = alir.kirim("jeda");
    const poll = alir.muat(); // interval / resume / "Muat ulang" saat kendali berjalan
    statusAntre[0].selesai({ ok: true, data: LAMA }); // daemon menjawab baca dengan status lama
    await poll;
    expect(log.status).toEqual([]); // tidak ada kilasan status lama
    kendaliAntre[0].selesai({ ok: true, data: BARU });
    await kendali;
    expect(log.status).toEqual([BARU]);
    expect(log.pemberitahuan.at(-1)).toBe(PESAN_KENDALI_OK);
  });

  it("polling DIMULAI selama kendali dan tiba SESUDAH jawaban kendali: diabaikan; akhir = status kendali", async () => {
    const { a, statusAntre, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const kendali = alir.kirim("jeda");
    const poll = alir.muat();
    kendaliAntre[0].selesai({ ok: true, data: BARU });
    await kendali;
    statusAntre[0].selesai({ ok: true, data: LAMA });
    await poll;
    expect(akhir(log)).toBe(BARU);
    expect(log.status).toEqual([BARU]);
  });

  it("polling DIMULAI sebelum kendali, tiba sesudah jawaban kendali: diabaikan", async () => {
    const { a, statusAntre, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const poll = alir.muat();
    const kendali = alir.kirim("jeda");
    kendaliAntre[0].selesai({ ok: true, data: BARU });
    await kendali;
    statusAntre[0].selesai({ ok: true, data: LAMA });
    await poll;
    expect(log.status).toEqual([BARU]);
  });

  it("polling DIMULAI sesudah kendali selesai: diterapkan (status daemon terbaru)", async () => {
    const { a, statusAntre, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const kendali = alir.kirim("jeda");
    kendaliAntre[0].selesai({ ok: true, data: BARU });
    await kendali;
    const lebihBaru = status(9, true);
    const poll = alir.muat();
    statusAntre[0].selesai({ ok: true, data: lebihBaru });
    await poll;
    expect(log.status).toEqual([BARU, lebihBaru]);
  });

  it("kendali tidak pasti membawa status → diterapkan meski polling lebih awal tiba belakangan", async () => {
    const { a, statusAntre, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const poll = alir.muat();
    const kendali = alir.kirim("lanjut");
    kendaliAntre[0].selesai({ ok: false, galat: "BATAS_WAKTU", pesan: "Daemon belum selesai.", pasti: false, status: BARU });
    await kendali;
    statusAntre[0].selesai({ ok: true, data: LAMA });
    await poll;
    expect(log.status).toEqual([BARU]);
    expect(log.pemberitahuan.at(-1)).toContain("TIDAK PASTI");
  });

  it("kendali gagal TANPA status (pasti:false / JARINGAN): polling lama yang tiba belakangan tidak diterapkan; status dibaca ulang", async () => {
    for (const gagal of [
      { ok: false as const, galat: "BATAS_WAKTU", pesan: "Daemon belum selesai.", pasti: false },
      { ok: false as const, galat: "JARINGAN", pesan: "Server PWA tak terjangkau (luring?)." },
    ]) {
      const { a, statusAntre, kendaliAntre } = api();
      const { k, log } = keluaran();
      const alir = new AlirSeneschal(a, k);
      const poll = alir.muat();
      const kendali = alir.kirim("henti_paksa", "semua");
      kendaliAntre[0].selesai(gagal);
      await kendali;
      statusAntre[0].selesai({ ok: true, data: LAMA });
      await poll;
      expect(log.status).toEqual([]); // status lama tidak tampil sebagai "terbaru"
      expect(statusAntre).toHaveLength(2); // baca ulang dimulai sesudah kendali
      statusAntre[1].selesai({ ok: true, data: BARU });
      await giliran();
      expect(log.status).toEqual([BARU]);
    }
  });

  it("kirimKendali melempar: sibuk dilepas, polling tidak macet, kendali berikutnya diterima", async () => {
    const { a, statusAntre } = api();
    const { k, log } = keluaran();
    let lempar = true;
    const asli = a.kirimKendali;
    a.kirimKendali = (...x) => (lempar ? Promise.reject(new Error("x")) : asli(...x));
    const alir = new AlirSeneschal(a, k);
    await expect(alir.kirim("jeda")).rejects.toThrow("x");
    expect(alir.sibuk).toBe(false);
    expect(log.sibuk).toEqual([true, false]);
    const poll = alir.muat();
    statusAntre[0].selesai({ ok: true, data: BARU });
    await poll;
    expect(log.status).toEqual([BARU]);
    lempar = false;
    const lagi = alir.kirim("lanjut");
    expect(alir.sibuk).toBe(true);
    void lagi;
  });

  it("antar-polling: yang lebih tua tidak menimpa yang lebih baru; memuat mati setelah semua selesai", async () => {
    const { a, statusAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const p1 = alir.muat();
    const p2 = alir.muat();
    const s2 = status(5);
    statusAntre[1].selesai({ ok: true, data: s2 });
    await p2;
    expect(log.memuat.at(-1)).toBe(true);
    statusAntre[0].selesai({ ok: true, data: status(6) });
    await p1;
    expect(log.status).toEqual([s2]);
    expect(log.memuat.at(-1)).toBe(false);
  });

  it("satu kendali pada satu waktu: kendali kedua ditolak tanpa memanggil daemon; sibuk true → false", async () => {
    const { a, kendaliAntre } = api();
    const { k, log } = keluaran();
    const alir = new AlirSeneschal(a, k);
    const pertama = alir.kirim("jeda");
    expect(await alir.kirim("henti_paksa", "semua")).toBe(false);
    expect(kendaliAntre).toHaveLength(1);
    kendaliAntre[0].selesai({ ok: true, data: BARU });
    expect(await pertama).toBe(true);
    await giliran();
    expect(log.sibuk).toEqual([true, false]);
  });
});

// ── fokus (review #24 B3) ───────────────────────────────────────────────────

function el(disabled = false) {
  const e = { disabled, dipanggil: 0, focus() {
    e.dipanggil += 1;
  } };
  return e as BisaFokus & { dipanggil: number };
}

describe("fokus alur kendali", () => {
  it("panel yang muncul benar-benar menerima focus()", () => {
    const panel = el();
    expect(jalankanFokus("panel-konfirmasi-henti", { "panel-konfirmasi-henti": panel })).toBe("panel-konfirmasi-henti");
    expect(panel.dipanggil).toBe(1);
    const pilih = el();
    jalankanFokus("panel-pilih-henti", { "panel-pilih-henti": pilih });
    expect(pilih.dipanggil).toBe(1);
  });

  it("batal (pemicu aktif): fokus langsung kembali ke pemicu", () => {
    const pemicu = el(false);
    expect(jalankanFokus("pemicu-henti", { "pemicu-henti": pemicu })).toBe("pemicu-henti");
    expect(pemicu.dipanggil).toBe(1);
  });

  it("'Ya, hentikan': pemicu masih disabled → ditunda (tak ada focus ke elemen disabled); setelah sibuk selesai → pemicu", () => {
    const pemicu = el(true);
    const hasil = el();
    expect(jalankanFokus("pemicu-henti", { "pemicu-henti": pemicu, hasil })).toBe("tunda");
    expect(pemicu.dipanggil + hasil.dipanggil).toBe(0);
    pemicu.disabled = false;
    expect(lanjutkanFokus("pemicu-henti", { "pemicu-henti": pemicu, hasil })).toBe("pemicu-henti");
    expect(pemicu.dipanggil).toBe(1);
    expect(hasil.dipanggil).toBe(0);
  });

  it("pemicu tetap disabled setelah kendali (mis. status hilang) → fokus ke wilayah hasil (aria-live), bukan body", () => {
    const pemicu = el(true);
    const hasil = el();
    expect(lanjutkanFokus("pemicu-henti", { "pemicu-henti": pemicu, hasil })).toBe("hasil");
    expect(hasil.dipanggil).toBe(1);
    expect(pemicu.dipanggil).toBe(0);
  });

  it("tanpa target → tidak memindahkan fokus", () => {
    expect(jalankanFokus(null, {})).toBeNull();
  });
});
