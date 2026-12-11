import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SeneschalPanel, type PropsPanel } from "@/components/seneschal/seneschal-panel";
import type { StatusPwa, TugasPwa } from "@/lib/seneschal/kontrak";
import {
  aksiTersedia,
  barisTugas,
  jelaskanKode,
  labelPutaran,
  langkahAlur,
  penjagaUrutan,
  pesanKendali,
  ringkasAktivitas,
  ringkasStatus,
  targetFokus,
  urlPr,
  type Alur,
} from "@/lib/seneschal/tampilan";
import * as tampilan from "@/lib/seneschal/tampilan";
import { SeneschalHomeLink } from "@/components/ledger/ledger-chip";

const STATUS: StatusPwa = {
  jeda: { terjeda: false, sebab: null },
  harian: { maks: 20, sisa: 17, alasan: null },
  slot: [
    { slot: "p1", jenis: "pekerja", sesi: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b" },
    { slot: "p2", jenis: "pekerja", sesi: null },
    { slot: "rev", jenis: "reviewer", sesi: null },
    { slot: "plan", jenis: "perencana", sesi: null },
  ],
  anomaliSlot: false,
  waktu: "2026-12-08T01:02:03.004Z",
};
const TERJEDA: StatusPwa = { ...STATUS, jeda: { terjeda: true, sebab: "DIJEDA" }, harian: { maks: 20, sisa: 0, alasan: "BATAS_HARIAN_HABIS" } };
const TUGAS: TugasPwa = {
  task: "T-7",
  status: "menunggu_review",
  slot: null,
  pr: 12,
  head: "a".repeat(40),
  diperbarui: "2026-12-08T01:02:03.004Z",
  repo: "adamramadhn/seneschal",
  putaran: 1,
  kode: "CI:CI_GAGAL",
};
const T = (o: Partial<TugasPwa>): TugasPwa => ({ ...TUGAS, ...o });

const c = (n: number) => String.fromCodePoint(n);

describe("tampilan: ringkasan & baris", () => {
  it("status berjalan / terjeda / rusak / anomali", () => {
    expect(ringkasStatus(STATUS).jeda).toEqual({ teks: "Berjalan (tidak terjeda)", nada: "ok" });
    expect(ringkasStatus(STATUS).harian.teks).toBe("Sisa harian 17 dari 20");
    expect(ringkasStatus(TERJEDA).jeda.teks).toBe("Terjeda: dijeda pemilik");
    expect(ringkasStatus(TERJEDA).harian.teks).toBe("Batas harian habis (0 dari 20)");
    expect(ringkasStatus({ ...STATUS, jeda: { terjeda: true, sebab: "TAK_TERBACA" } }).jeda.nada).toBe("bahaya");
    expect(ringkasStatus({ ...STATUS, harian: { maks: 20, sisa: 0, alasan: "BATAS_HARIAN_RUSAK" } }).harian.nada).toBe("bahaya");
    expect(ringkasStatus({ ...STATUS, anomaliSlot: true }).anomali).toBe(true);
    expect(ringkasStatus(STATUS).slot.map((s) => s.sesi)).toEqual(["3f2b8c1e-5a4", "kosong", "kosong", "kosong"]);
  });

  it("barisTugas: label, PR (tautan), head pendek, putaran, kode; teks di-escape seperti ledger", () => {
    expect(barisTugas(TUGAS)).toMatchObject({
      task: "T-7",
      status: "Menunggu review",
      slot: "—",
      pr: "#12",
      prUrl: "https://github.com/adamramadhn/seneschal/pull/12",
      head: "aaaaaaaaaaaa",
      putaran: "perbaikan 1/3",
      kode: { kode: "CI:CI_GAGAL", teks: "CI: check CI gagal", makna: "Putaran ulang", dikenal: true },
      keLedger: false,
    });
    expect(barisTugas(T({ status: "berjalan", slot: "p1" })).slot).toBe("p1");
    expect(barisTugas({ ...TUGAS, pr: null, head: null, repo: null, putaran: null, kode: null })).toMatchObject({ pr: "—", prUrl: null, head: "—", putaran: null, kode: null });
    // (a) pilot T-4: task selesai menampilkan PR dan head, bukan "PR —".
    expect(barisTugas(T({ task: "T-4", status: "selesai", pr: 124, head: "b".repeat(40), kode: null }))).toMatchObject({
      status: "Selesai",
      pr: "#124",
      prUrl: "https://github.com/adamramadhn/seneschal/pull/124",
      head: "bbbbbbbbbbbb",
    });
    expect(barisTugas(T({ status: "berhenti", putaran: 3, kode: "PUTARAN_HABIS" })).kode).toMatchObject({ makna: "Berhenti", teks: "batas 3 putaran perbaikan habis" });
    expect(barisTugas(T({ status: "menunggu_pemilik", kode: null })).keLedger).toBe(true);
    // Data tervalidasi kontrak tak memuat karakter tak tampak, tetapi tampilan tetap meng-escape.
    expect(barisTugas({ ...TUGAS, task: `T-7${c(0x202e)}x` }).task).toBe("T-7\\u{202E}x");
  });

  it("urlPr: hanya repo pemilik/nama yang sah dan PR bulat positif", () => {
    expect(urlPr("o/r", 5)).toBe("https://github.com/o/r/pull/5");
    expect(urlPr("o/r.js", 5)).toBe("https://github.com/o/r.js/pull/5");
    for (const repo of [null, "r", "o/r/x", "https://x/o/r", "o/..", "o/.", "-o/r", "o/r?x", "o/r#x", "javascript:x/y"]) expect(urlPr(repo, 5)).toBeNull();
    for (const pr of [null, 0, -1, 1.5, Number.NaN]) expect(urlPr("o/r", pr)).toBeNull();
  });

  it("labelPutaran", () => {
    expect([0, 1, 3, null].map(labelPutaran)).toEqual(["putaran pertama", "perbaikan 1/3", "perbaikan 3/3", null]);
  });

  it("jelaskanKode: kode tetap, awalan keluarga, tak dikenal, tak sah", () => {
    expect(jelaskanKode("KELUAR_NON_NOL")).toEqual({ kode: "KELUAR_NON_NOL", teks: "sesi agent keluar dengan galat", dikenal: true });
    expect(jelaskanKode("REVIEW:PERLU_PERBAIKAN").teks).toBe("reviewer meminta perbaikan");
    expect(jelaskanKode("REVIEW:TOLAK").teks).toContain("menolak pendekatan");
    expect(jelaskanKode("BASIS_GAGAL:GIT_GAGAL").teks).toBe("basis main tidak bisa disiapkan: operasi git gagal");
    expect(jelaskanKode("CI:CI_BATAS_WAKTU").teks).toBe("CI: CI melewati batas waktu");
    expect(jelaskanKode("GERBANG:TODO_TANPA_PND")).toMatchObject({ teks: "gerbang pasca-review", dikenal: true });
    expect(jelaskanKode("HALTED:CAIRN_HALTED").teks).toBe("antrean merge dihentikan: antrean dihentikan (halted) di Cairn");
    expect(jelaskanKode("SPAWN_GAGAL:SLOT_AKTIF")).toMatchObject({ teks: "sesi gagal dimulai", dikenal: true });
    expect(jelaskanKode("KODE_BARU_X")).toMatchObject({ kode: "KODE_BARU_X", dikenal: false, teks: "kode tak dikenal di PWA ini" });
    // Prototipe tidak dianggap kode dikenal.
    expect(jelaskanKode("CONSTRUCTOR").dikenal).toBe(false);
    expect(jelaskanKode("__proto__")).toMatchObject({ dikenal: false, teks: "kode tidak sah" });
  });

  it("ringkasAktivitas: bekerja → terjeda → pemilik → CI → review → merge → antre → menganggur", () => {
    const kosong: StatusPwa = { ...STATUS, slot: STATUS.slot.map((e) => ({ ...e, sesi: null })) };
    const daftar = [T({ status: "menunggu_pemilik" }), T({ task: "T-8", status: "menunggu_ci" }), T({ task: "T-9", status: "selesai" })];
    expect(ringkasAktivitas(STATUS, daftar)).toMatchObject({ teks: "Bekerja (1 sesi)", nada: "ok", pemilik: 1 });
    expect(ringkasAktivitas(STATUS, daftar).rincian.map((r) => [r.label, r.n])).toEqual([
      ["Menunggu pemilik", 1],
      ["Menunggu CI", 1],
    ]);
    expect(ringkasAktivitas({ ...kosong, jeda: { terjeda: true, sebab: "DIJEDA" } }, daftar).teks).toBe("Terjeda — tidak ada sesi baru");
    expect(ringkasAktivitas(kosong, daftar)).toMatchObject({ teks: "Menunggu pemilik (1) di /ledger", nada: "perhatian" });
    expect(ringkasAktivitas(kosong, [T({ status: "menunggu_ci" })]).teks).toBe("Menunggu CI (1)");
    expect(ringkasAktivitas(kosong, [T({ status: "menunggu_review" })]).teks).toBe("Menunggu review (1)");
    expect(ringkasAktivitas(kosong, [T({ status: "di_antrean_merge" })]).teks).toBe("Di antrean merge (1)");
    expect(ringkasAktivitas(kosong, [T({ status: "antre" })]).teks).toBe("Menunggu slot (1 antre)");
    expect(ringkasAktivitas({ ...kosong, harian: { maks: 20, sisa: 0, alasan: "BATAS_HARIAN_HABIS" } }, [T({ status: "antre" })]).teks).toBe("Tertahan: batas harian (1 antre)");
    expect(ringkasAktivitas({ ...kosong, anomaliSlot: true }, [T({ status: "antre" })]).nada).toBe("bahaya");
    expect(ringkasAktivitas(kosong, [T({ status: "selesai" }), T({ status: "berhenti" })])).toMatchObject({ teks: "Menganggur", pemilik: 0 });
    expect(ringkasAktivitas(kosong, null).teks).toBe("Menganggur");
  });

  it("aksiTersedia: jeda saat berjalan, lanjut saat terjeda, kosong tanpa status", () => {
    expect(aksiTersedia(STATUS)).toEqual({ jeda: true, lanjut: false, reset: true, henti: true });
    expect(aksiTersedia(TERJEDA)).toEqual({ jeda: false, lanjut: true, reset: true, henti: true });
    expect(aksiTersedia(null)).toEqual({ jeda: false, lanjut: false, reset: false, henti: false });
  });

  it("pesanKendali: hasil tidak pasti diberi peringatan jangan diulang", () => {
    expect(pesanKendali({ galat: "BATAS_WAKTU", pesan: "Daemon belum selesai.", pasti: false })).toContain("TIDAK PASTI");
    expect(pesanKendali({ galat: "KENDALI_ANTRE_PENUH", pesan: "Antrean penuh.", pasti: true })).toBe("Antrean penuh.");
  });
});

describe("alur konfirmasi", () => {
  const jalan = (langkah: Parameters<typeof langkahAlur>[1][], awal: Alur = { tahap: "diam" }) => {
    let a = awal;
    const kirim: unknown[] = [];
    for (const l of langkah) {
      const r = langkahAlur(a, l);
      a = r.alur;
      if (r.kirim) kirim.push(r.kirim);
    }
    return { a, kirim };
  };

  it("henti paksa: KONFIRMASI GANDA (pilih target → setuju) sebelum dikirim", () => {
    expect(jalan([{ jenis: "minta-henti" }]).kirim).toEqual([]);
    expect(jalan([{ jenis: "minta-henti" }, { jenis: "pilih-target", target: "p2" }]).kirim).toEqual([]);
    const r = jalan([{ jenis: "minta-henti" }, { jenis: "pilih-target", target: "semua" }, { jenis: "setuju" }]);
    expect(r.kirim).toEqual([{ aksi: "henti_paksa", slot: "semua" }]);
    expect(r.a).toEqual({ tahap: "diam" });
  });

  it("setuju/pilih target di luar tahapnya tidak mengirim apa pun; batal mengosongkan", () => {
    expect(jalan([{ jenis: "setuju" }]).kirim).toEqual([]);
    expect(jalan([{ jenis: "pilih-target", target: "p1" }, { jenis: "setuju" }]).kirim).toEqual([]);
    expect(jalan([{ jenis: "minta-henti" }, { jenis: "pilih-target", target: "p1" }, { jenis: "batal" }, { jenis: "setuju" }]).kirim).toEqual([]);
  });

  it("reset harian: satu konfirmasi", () => {
    expect(jalan([{ jenis: "minta-reset" }, { jenis: "setuju" }]).kirim).toEqual([{ aksi: "reset_harian" }]);
  });
});

const props = (o: Partial<PropsPanel> = {}): PropsPanel => ({
  status: STATUS,
  galatStatus: null,
  tugas: [TUGAS],
  galatTugas: null,
  memuat: false,
  sibuk: false,
  alur: { tahap: "diam" },
  pemberitahuan: null,
  onJeda: () => {},
  onLanjut: () => {},
  onLangkah: () => {},
  ...o,
});
const render = (o: Partial<PropsPanel> = {}) => renderToStaticMarkup(createElement(SeneschalPanel, props(o)));
const tombol = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

describe("render halaman /seneschal", () => {
  it("berjalan: status, slot, tugas; tombol Jeda/Reset/Henti (tanpa Lanjut)", () => {
    const html = render();
    expect(html).toContain("Berjalan (tidak terjeda)");
    expect(html).toContain("Sisa harian 17 dari 20");
    expect(html).toContain('data-testid="slot-p1"');
    expect(html).toContain("Menunggu review");
    expect(tombol(html)).toEqual(["Jeda", "Reset harian", "Henti paksa…"]);
  });

  it("aktivitas di atas; PR = tautan GitHub (44px), putaran, kode berhenti; menunggu pemilik → /ledger", () => {
    const html = render({
      tugas: [
        T({ task: "T-4", status: "selesai", pr: 124, head: "b".repeat(40), kode: null, putaran: 1 }),
        T({ task: "T-5", status: "berhenti", putaran: 3, kode: "PUTARAN_HABIS", pr: null }),
        T({ task: "T-6", status: "menunggu_pemilik", kode: null }),
      ],
      versiTugas: 2,
    });
    expect(html.indexOf('data-testid="aktivitas"')).toBeLessThan(html.indexOf('data-testid="status"'));
    expect(html).toContain("Bekerja (1 sesi)");
    expect(html).toMatch(/<a href="https:\/\/github.com\/adamramadhn\/seneschal\/pull\/124" target="_blank" rel="noopener noreferrer" data-testid="tautan-pr" class="[^"]*min-h-11/);
    expect(html).toContain("bbbbbbbbbbbb");
    expect(html).toContain("perbaikan 3/3");
    expect(html).toContain("Berhenti: batas 3 putaran perbaikan habis");
    expect(html).toContain("PUTARAN_HABIS");
    const ledger = [...html.matchAll(/<a[^>]*href="\/ledger"[^>]*>([^<]*)<\/a>/g)];
    expect(ledger.map((m) => m[1])).toEqual(["Buka /ledger — 1 task menunggu persetujuan", "Periksa kartu di /ledger"]);
    for (const m of ledger) expect(m[0]).toContain("h-11");
    expect(html).not.toContain('data-testid="daemon-v1"');
  });

  it("badge Berhenti memakai jam server (StatusPwa.waktu), bukan jam HP (review #29 S1)", () => {
    vi.useFakeTimers();
    try {
      // Jam HP 2 hari di depan server; task berhenti 23 jam sebelum jam server → tetap dihitung.
      vi.setSystemTime(new Date("2026-12-10T01:02:03.004Z"));
      const berhenti = (diperbarui: string) =>
        render({ tugas: [T({ task: "T-5", status: "berhenti", kode: "PUTARAN_HABIS", diperbarui })], versiTugas: 2 });
      const pil = (html: string) => /data-testid="aktivitas"[\s\S]*?Berhenti(?:<!-- -->)? (?:<!-- -->)?1</.test(html);
      expect(pil(berhenti("2026-12-07T02:02:03.004Z"))).toBe(true);
      // 25 jam sebelum jam server → tidak dihitung walau jam HP dipakai mundur.
      expect(pil(berhenti("2026-12-07T00:02:03.004Z"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("daemon v1: catatan versi, PR tanpa tautan", () => {
    const html = render({ tugas: [T({ repo: null, putaran: null, kode: null })], versiTugas: 1 });
    expect(html).toContain('data-testid="daemon-v1"');
    expect(html).not.toContain('data-testid="tautan-pr"');
    expect(html).toContain("PR #12");
  });

  it("terjeda: tombol Lanjut, bukan Jeda", () => {
    expect(tombol(render({ status: TERJEDA }))).toEqual(["Lanjut", "Reset harian", "Henti paksa…"]);
  });

  it("daemon tidak berjalan → 'Seneschal belum aktif', tombol kendali nonaktif", () => {
    const html = render({ status: null, tugas: null, galatStatus: { galat: "TIDAK_AKTIF", pesan: "Seneschal belum aktif (daemon tidak berjalan)." }, galatTugas: { galat: "TIDAK_AKTIF", pesan: "x" } });
    expect(html).toContain('data-testid="belum-aktif"');
    expect(html).toContain("Seneschal belum aktif");
    for (const b of [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0])) expect(b).toMatch(/disabled/);
    expect(html).not.toContain('data-testid="galat"');
  });

  it("galat lain ditampilkan jelas dengan kodenya", () => {
    const html = render({ status: null, galatStatus: { galat: "JAWABAN_TIDAK_VALID", pesan: "Jawaban daemon tidak sesuai kontrak." } });
    expect(html).toContain("Status Seneschal gagal dimuat");
    expect(html).toContain("JAWABAN_TIDAK_VALID");
  });

  it("henti paksa langkah 1: pilihan target; langkah 2: konfirmasi eksplisit dengan target", () => {
    const l1 = render({ alur: { tahap: "pilih-henti" } });
    expect(l1).toContain("langkah 1 dari 2");
    expect(tombol(l1)).toEqual([
      "slot p1 (pekerja)",
      "slot p2 (pekerja)",
      "slot rev (reviewer)",
      "slot plan (perencana)",
      "SEMUA sesi (jeda dulu, lalu hentikan)",
      "Batal",
    ]);
    const l2 = render({ alur: { tahap: "konfirmasi-henti", target: "semua" } });
    expect(l2).toContain("langkah 2 dari 2");
    expect(l2).toContain("SEMUA sesi");
    expect(tombol(l2)).toEqual(["Ya, hentikan sekarang", "Batal"]);
  });

  it("sedang mengirim kendali → tombol konfirmasi nonaktif", () => {
    const html = render({ sibuk: true, alur: { tahap: "konfirmasi-henti", target: "p1" } });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Ya, hentikan sekarang/);
  });

  it("pemberitahuan hasil tidak pasti tampil", () => {
    const html = render({ pemberitahuan: { teks: "Hasil TIDAK PASTI: …", nada: "bahaya" } });
    expect(html).toContain('data-testid="pemberitahuan"');
  });
});

// ── klien browser ───────────────────────────────────────────────────────────

describe("klien browser /api/seneschal", () => {
  let events: string[];
  const panggilan: { url: string; init?: RequestInit }[] = [];
  beforeEach(() => {
    events = [];
    panggilan.length = 0;
    const w = new EventTarget();
    w.addEventListener("hermes:auth-expired", () => events.push("auth"));
    vi.stubGlobal("window", w);
  });
  afterEach(() => vi.unstubAllGlobals());

  const fetchJawab = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      panggilan.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });

  it("review #30 S1: kirimArahan mengirim teks NFC (sama dengan yang diukur penghitung)", async () => {
    const { kirimArahan } = await import("@/lib/seneschal/browser");
    fetchJawab(200, { ok: true, arahan: { permintaan: "P-1", status: "baru" } });
    const nfd = "\u1100\u1161".repeat(3); // "가" ×3 dalam bentuk NFD
    await kirimArahan(nfd, "kunci_uji_00000001");
    expect(JSON.parse(String(panggilan[0].init?.body))).toEqual({ teks: "가가가", kunci: "kunci_uji_00000001" });
  });

  it("kendali henti paksa mengirim aksi + slot + konfirmasi; jeda hanya aksi", async () => {
    const { kirimKendali } = await import("@/lib/seneschal/browser");
    fetchJawab(200, { ok: true, status: STATUS });
    expect(await kirimKendali("henti_paksa", "p1")).toEqual({ ok: true, data: STATUS });
    await kirimKendali("jeda");
    expect(panggilan.map((p) => [p.url, p.init?.method, p.init?.body])).toEqual([
      ["/api/seneschal/kendali", "POST", '{"aksi":"henti_paksa","slot":"p1","konfirmasi":"henti"}'],
      ["/api/seneschal/kendali", "POST", '{"aksi":"jeda"}'],
    ]);
  });

  it("jawaban server yang tak sesuai kontrak → JAWABAN_TIDAK_VALID (validasi ulang di browser)", async () => {
    const { ambilStatus, ambilTugas } = await import("@/lib/seneschal/browser");
    fetchJawab(200, { ok: true, status: { ...STATUS, catatan: "x" } });
    expect(await ambilStatus()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
    fetchJawab(200, { ok: true, tugas: [{ ...TUGAS, judul: "teks" }], versi: 2 });
    expect(await ambilTugas()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
    // Tanpa / versi asing, atau v1 yang membawa kunci v2 terisi → tidak sah.
    for (const versi of [undefined, 3, "2"]) {
      fetchJawab(200, { ok: true, tugas: [TUGAS], versi });
      expect(await ambilTugas()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
    }
    fetchJawab(200, { ok: true, tugas: [TUGAS], versi: 1 });
    expect(await ambilTugas()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
    fetchJawab(200, { ok: true, tugas: [{ ...TUGAS, kode: "teks bebas" }], versi: 2 });
    expect(await ambilTugas()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
    fetchJawab(200, { ok: true, tugas: [TUGAS], versi: 2 });
    expect(await ambilTugas()).toEqual({ ok: true, data: { tugas: [TUGAS], versi: 2 } });
    const v1 = { ...TUGAS, repo: null, putaran: null, kode: null };
    fetchJawab(200, { ok: true, tugas: [v1], versi: 1 });
    expect(await ambilTugas()).toEqual({ ok: true, data: { tugas: [v1], versi: 1 } });
  });

  it("galat server: pesan tetap + status tidak pasti diteruskan; 401 → sesi habis", async () => {
    const { kirimKendali, ambilStatus } = await import("@/lib/seneschal/browser");
    fetchJawab(504, { ok: false, galat: "BATAS_WAKTU", pesan: "Daemon belum selesai dalam 10 detik.", pasti: false, status: TERJEDA });
    expect(await kirimKendali("lanjut")).toEqual({ ok: false, galat: "BATAS_WAKTU", pesan: "Daemon belum selesai dalam 10 detik.", pasti: false, status: TERJEDA });
    fetchJawab(503, { ok: false, galat: "TIDAK_AKTIF", pesan: "Seneschal belum aktif." });
    expect(await ambilStatus()).toMatchObject({ ok: false, galat: "TIDAK_AKTIF" });
    fetchJawab(401, { ok: false, error: { kind: "access" } });
    expect(await ambilStatus()).toMatchObject({ ok: false, galat: "SESI_HABIS" });
    expect(events).toEqual(["auth"]);
  });
});

// ── susulan M6 ──────────────────────────────────────────────────────────────

describe("fokus & target sentuh (susulan M6)", () => {
  it("targetFokus: panel saat muncul, kembali ke pemicu saat batal/selesai", () => {
    expect(targetFokus("diam", "pilih-henti")).toBe("panel-pilih-henti");
    expect(targetFokus("pilih-henti", "konfirmasi-henti")).toBe("panel-konfirmasi-henti");
    expect(targetFokus("konfirmasi-henti", "diam")).toBe("pemicu-henti");
    expect(targetFokus("pilih-henti", "diam")).toBe("pemicu-henti");
    expect(targetFokus("diam", "konfirmasi-reset")).toBe("panel-konfirmasi-reset");
    expect(targetFokus("konfirmasi-reset", "diam")).toBe("pemicu-reset");
    expect(targetFokus("diam", "diam")).toBeNull();
  });

  it("panel konfirmasi/pilih bisa menerima fokus (tabindex -1); alertdialog tetap", () => {
    const henti = render({ alur: { tahap: "konfirmasi-henti", target: "p1" } });
    expect(henti).toMatch(/<div[^>]*data-testid="konfirmasi-henti"[^>]*role="alertdialog"[^>]*tabindex="-1"|<div[^>]*role="alertdialog"[^>]*tabindex="-1"/);
    expect(render({ alur: { tahap: "pilih-henti" } })).toMatch(/data-testid="pilih-henti"[^>]*tabindex="-1"/);
    expect(render({ alur: { tahap: "konfirmasi-reset" } })).toMatch(/data-testid="konfirmasi-reset"[^>]*tabindex="-1"/);
  });

  it("semua tombol panel setinggi 44px (h-11), tidak ada h-10", () => {
    for (const alur of [{ tahap: "diam" }, { tahap: "pilih-henti" }, { tahap: "konfirmasi-henti", target: "semua" }, { tahap: "konfirmasi-reset" }] as Alur[]) {
      const html = render({ alur });
      const kelas = [...html.matchAll(/<button[^>]*class="([^"]*)"/g)].map((m) => m[1]);
      expect(kelas.length).toBeGreaterThan(0);
      for (const k of kelas) expect(k.split(" ")).toContain("h-11");
      expect(html).not.toMatch(/\bh-10\b/);
    }
  });
});

describe("urutan jawaban (polling vs kendali)", () => {
  it("polling yang dimulai sebelum kendali tetapi selesai sesudahnya diabaikan", () => {
    const u = penjagaUrutan();
    const polling = u.mulai();
    const kendali = u.mulai();
    expect(u.terima(kendali)).toBe(true);
    expect(u.terima(polling)).toBe(false);
    const pollingBaru = u.mulai();
    expect(u.terima(pollingBaru)).toBe(true);
  });

  it("dua polling tumpang tindih: hanya yang lebih baru (atau yang tiba berurutan) diterapkan", () => {
    const u = penjagaUrutan();
    const a = u.mulai();
    const b = u.mulai();
    expect(u.terima(a)).toBe(true);
    expect(u.terima(b)).toBe(true);
    const c = u.mulai();
    const d = u.mulai();
    expect(u.terima(d)).toBe(true);
    expect(u.terima(c)).toBe(false);
  });
});

describe("navigasi mobile & ekspor", () => {
  it("SeneschalHomeLink menuju /seneschal", () => {
    const html = renderToStaticMarkup(createElement(SeneschalHomeLink, {}));
    expect(html).toMatch(/href="\/seneschal"/);
    expect(html).toContain("Seneschal");
  });

  it("ekspor jenisSlot yang tak terpakai sudah dihapus", () => {
    expect("jenisSlot" in tampilan).toBe(false);
  });
});
