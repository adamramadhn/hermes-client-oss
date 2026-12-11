import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bolehSetuju, idSah, MAKS_DAFTAR_UMUM, setujuDiizinkan, toApprovalCard, type ApprovalCard } from "@/lib/ledger/card";
import { kutip, kutipPath, paragrafAman, tampil, tampilParagraf, teksAman } from "@/lib/ledger/escape";
import type { CairnApproval, CairnTask, LedgerOverview } from "@/lib/ledger/types";
import { groupPending, queueRows, rapikanOverview } from "@/lib/ledger/view";

/**
 * Fixture = keluaran ASLI `kartuSpec`/`kartuKontrak`/`kartuSensitif` daemon Seneschal
 * (seneschal, versi saat fixture dibuat, dibangkitkan ulang dengan hasil identik; packages/orchestrator/src/kartu/kartu.ts), dengan
 * masukan berisi bidi U+202E, ZWJ, U+2028, dan `\n`. Disimpan ber-escape JSON (ASCII).
 */
const FIX = JSON.parse(readFileSync(path.join(__dirname, "fixtures/kartu-daemon.json"), "utf8")) as Record<
  "spec" | "kontrak" | "sensitif",
  Record<string, unknown>
>;

const c = (n: number) => String.fromCodePoint(n);
const RLO = c(0x202e);
const ZWJ = c(0x200d);
const LS = c(0x2028);
const PS = c(0x2029);
const ZWSP = c(0x200b);
/** Tidak satu pun karakter tak tampak mentah boleh tersisa di teks tampilan. */
const TAK_TAMPAK = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function approval(over: Partial<CairnApproval> = {}): CairnApproval {
  return {
    id: "APR-10",
    project: "PRJ-1",
    task: "T-6",
    jenis: "spec",
    kartu: {},
    status: "waiting",
    keputusan: null,
    catatan: null,
    pending: null,
    gerbang: null,
    dibuat: "2026-12-04T00:00:00.000Z",
    dibuat_peran: "system",
    anak: null,
    ...over,
  };
}

function task(id: string, over: Partial<CairnTask> = {}): CairnTask {
  return { id, project: "PRJ-1", judul: id, repo: "r", status: "build", alasan_blocked: [], depends_on: [], induk: "T-6", warisan_dicabut: false, ...over };
}

const kartuDari = (a: Partial<CairnApproval>, tasks: CairnTask[] = []) =>
  toApprovalCard(approval(a), {
    projectName: "Kerangka",
    digest: undefined,
    openPending: [],
    tasks: new Map(tasks.map((t) => [t.id, t])),
    indeks: 0,
  });

const takDikenal = (card: ApprovalCard) => (card.struktur.kind === "tak-dikenal" ? card.struktur.alasan : null);
const salin = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Semua string di model tampilan (rekursif). */
function semuaTeks(x: unknown, out: string[] = []): string[] {
  if (typeof x === "string") out.push(x);
  else if (Array.isArray(x)) x.forEach((y) => semuaTeks(y, out));
  else if (x && typeof x === "object") Object.values(x).forEach((y) => semuaTeks(y, out));
  return out;
}

// ── escape ──────────────────────────────────────────────────────────────────

describe("escape: sama dengan daemon", () => {
  it("tampil: bidi, ZWJ, ZWSP, U+2028/2029, newline, tab → \\u{XXXX} terlihat", () => {
    expect(tampil(`a${RLO}b${ZWJ}c${ZWSP}d${LS}e${PS}f\ng\th`)).toBe(
      "a\\u{202E}b\\u{200D}c\\u{200B}d\\u{2028}e\\u{2029}f\\u{000A}g\\u{0009}h"
    );
  });

  it("tampilParagraf mempertahankan \\n saja", () => {
    expect(tampilParagraf(`x${RLO}\ny${LS}`)).toBe("x\\u{202E}\ny\\u{2028}");
  });

  it("idempoten: teks yang sudah di-escape daemon tidak berubah", () => {
    const sekali = tampilParagraf(`judul ${RLO} "kutip"\nbaris`);
    expect(tampilParagraf(sekali)).toBe(sekali);
    expect(tampilParagraf(FIX.sensitif.konteks as string)).toBe(FIX.sensitif.konteks);
    expect(tampilParagraf(FIX.spec.konteks as string)).toBe(FIX.spec.konteks);
  });

  it("kutip / kutipPath: satu nilai tak bisa tampil seperti dua", () => {
    expect(kutip('a": src/**')).toBe('"a\\": src/**"');
    expect(kutip(`x${c(0x201c)}y`)).toBe('"x\\u{201C}y"');
    expect(kutipPath(`src/${c(0xe9)}${RLO}.ts`)).toBe('"src/\\u{00E9}\\u{202E}.ts"');
  });

  it("teksAman / paragrafAman: non-string → string kosong", () => {
    expect(teksAman(undefined)).toBe("");
    expect(teksAman(42)).toBe("");
    expect(paragrafAman(`a\nb${RLO}`)).toBe("a\nb\\u{202E}");
  });
});

// ── spec ────────────────────────────────────────────────────────────────────

describe("kartu spec daemon", () => {
  const card = kartuDari({ jenis: "spec", kartu: FIX.spec });

  it("lolos validasi: kriteria + rencana tampil ber-escape", () => {
    expect(takDikenal(card)).toBeNull();
    if (card.struktur.kind !== "spec") throw new Error(card.struktur.kind);
    expect(card.struktur.kriteria).toEqual(["Tautan reset berlaku 30 menit", "Judul \\u{202E}gpj.exe aman", "baris1\\u{000A}baris2"]);
    const r = card.struktur.rencana;
    expect(r?.judul).toBe('"Reset sandi \\u{200D} \\"mandiri\\""');
    expect(r?.ringkasan).toBe("Dua anak.\\u{2028}Satu sensitif.");
    expect(r?.anak.map((a) => [a.task, a.judul, a.sensitif])).toEqual([
      ["T-7", '"API token reset"', true],
      ["T-8", '"Template email"', false],
    ]);
    expect(r?.bukti.basis).toBe("a".repeat(40));
    expect(bolehSetuju(card)).toBe(true);
  });

  it("konteks mempertahankan \\n daemon (satu baris per item), tanpa karakter tak tampak mentah", () => {
    expect(card.konteks?.split("\n").length).toBeGreaterThan(5);
    for (const t of semuaTeks(card)) expect(t.replace(/\n/g, "")).not.toMatch(TAK_TAMPAK);
  });

  it.each([
    ["kriteria kosong", (k: Record<string, unknown>) => (k.kriteria = [])],
    ["kriteria bukan string", (k: Record<string, unknown>) => (k.kriteria = [1])],
    ["rencana tanpa bukti", (k: Record<string, unknown>) => delete k.bukti_rencana],
    ["basis bukan SHA", (k: Record<string, unknown>) => ((k.bukti_rencana as Record<string, unknown>).basis = "HEAD")],
    ["anak rencana task tak sah", (k: Record<string, unknown>) => (((k.rencana as Record<string, unknown>).anak as Record<string, unknown>[])[0].task = "../x")],
    ["kunci asing", (k: Record<string, unknown>) => (k.html = "<b>x</b>")],
    ["kunci jenis lain (cakupan)", (k: Record<string, unknown>) => (k.cakupan = { berkas: ["**"] })],
    ["keputusan hilang", (k: Record<string, unknown>) => delete k.keputusan],
    ["opsi bukan daftar", (k: Record<string, unknown>) => (k.opsi = "A")],
  ])("%s → tak-dikenal, tanpa Setuju", (_, ubah) => {
    const k = salin(FIX.spec);
    ubah(k);
    const card = kartuDari({ jenis: "spec", kartu: k });
    expect(takDikenal(card)).not.toBeNull();
    expect(bolehSetuju(card)).toBe(false);
    expect(setujuDiizinkan(card, "setuju")).toBe(false);
    expect(setujuDiizinkan(card, "tolak")).toBe(true);
  });
});

// ── kontrak ─────────────────────────────────────────────────────────────────

describe("kartu kontrak daemon + snapshot Cairn", () => {
  const snapshot = salin(FIX.kontrak.anak);
  const tasks = [task("T-7"), task("T-8", { status: "merged" })];

  it("cakupan dan anak dari SNAPSHOT, dengan status warisan", () => {
    const card = kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: snapshot }, tasks);
    if (card.struktur.kind !== "kontrak") throw new Error(takDikenal(card) ?? card.struktur.kind);
    expect(card.struktur.cakupan).toEqual({ berkas: ['"src/auth/**"', '"docs/*.md"'], maksBaris: 300, bawaan: false });
    expect(card.struktur.snapshot).toBe("ada");
    expect(card.struktur.anak.map((a) => [a.task, a.judul, a.warisan, a.cakupan.maksBaris, a.cakupan.bawaan])).toEqual([
      ["T-7", '"API \\u{202E}token"', "mewarisi", 400, true],
      ["T-8", '"Template email"', "merged", 120, false],
    ]);
  });

  it("warisan dicabut / task tak ditemukan / induk beda ditandai", () => {
    const card = kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: snapshot }, [
      task("T-7", { warisan_dicabut: true }),
    ]);
    if (card.struktur.kind !== "kontrak") throw new Error(card.struktur.kind);
    expect(card.struktur.anak.map((a) => a.warisan)).toEqual(["dicabut", "tak-ditemukan"]);
    const beda = kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: snapshot }, [task("T-7", { induk: "T-99" }), task("T-8")]);
    if (beda.struktur.kind !== "kontrak") throw new Error(beda.struktur.kind);
    expect(beda.struktur.anak[0].warisan).toBe("induk-beda");
  });

  it("kartu menyebut anak tetapi snapshot tidak ada → tak-dikenal", () => {
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: null }))).toMatch(/snapshot/);
  });

  it("snapshot ≠ anak kartu → tak-dikenal", () => {
    const lain = [...salin(snapshot as unknown[]).slice(0, 1), { task: "T-99", judul: "x", cakupan: { berkas: ["**"] } }];
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: lain }))).toMatch(/snapshot/);
  });

  it("kontrak tanpa anak, approval lama tanpa snapshot → sah, 'tanpa-snapshot'", () => {
    const k = salin(FIX.kontrak);
    delete k.anak;
    const card = kartuDari({ jenis: "kontrak", kartu: k, anak: null });
    expect(card.struktur).toMatchObject({ kind: "kontrak", snapshot: "tanpa-snapshot", anak: [] });
  });

  it.each([
    ["glob tidak sah", (k: Record<string, unknown>) => ((k.cakupan as Record<string, unknown>).berkas = ["src/../etc"])],
    ["maks_baris 0", (k: Record<string, unknown>) => ((k.cakupan as Record<string, unknown>).maks_baris = 0)],
    ["cakupan kunci asing", (k: Record<string, unknown>) => ((k.cakupan as Record<string, unknown>).semua = true)],
    ["anak ganda", (k: Record<string, unknown>) => (k.anak = [...(k.anak as unknown[]), (k.anak as unknown[])[0]])],
  ])("%s → tak-dikenal", (_, ubah) => {
    const k = salin(FIX.kontrak);
    ubah(k);
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: k, anak: snapshot }, tasks))).not.toBeNull();
  });

  it("snapshot rusak (bukan daftar / entri tanpa cakupan) → tak-dikenal", () => {
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: { T7: 1 } }))).not.toBeNull();
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: FIX.kontrak, anak: [{ task: "T-7", judul: "x" }] }))).not.toBeNull();
  });

  it("kontrak bebas (agent) dengan snapshot anak tetapi tanpa cakupan → tak-dikenal (pewaris wajib terlihat)", () => {
    const card = kartuDari({ jenis: "kontrak", dibuat_peran: "agent", kartu: { keputusan: "OK?" }, anak: snapshot });
    expect(takDikenal(card)).not.toBeNull();
  });
});

// ── sensitif ────────────────────────────────────────────────────────────────

describe("kartu sensitif daemon", () => {
  const H = "1".repeat(40);
  const B = "2".repeat(40);

  it("PR, SHA, berkas per SHA (path dikutip), aneh, tautan tervalidasi", () => {
    const card = kartuDari({ jenis: "sensitif", kartu: FIX.sensitif });
    if (card.struktur.kind !== "sensitif") throw new Error(takDikenal(card) ?? card.struktur.kind);
    const s = card.struktur;
    expect([s.pr, s.headSha, s.basisSha]).toEqual([42, H, B]);
    expect(s.berkas.map((b) => [b.status, b.path, b.modeLama, b.modeBaru, b.aneh])).toEqual([
      ["M", '".github/workflows/ci.yml"', "100644", "100644", []],
      ["A", '"src/a\\u{202E}b.ts"', "000000", "100644", ["PATH_KONTROL"]],
      ["M", '"scripts/run.sh"', "100644", "100755", ["MODE_BERUBAH"]],
    ]);
    expect(s.tautanDiff).toBe(`https://github.com/adamramadhn/hermes-client/compare/${B}...${H}`);
    expect(s.review.sha).toBe(H);
    expect(s.ci).toHaveLength(2);
    expect(s.diffstat.split("\n").at(-1)).toBe("4 berkas, +12 -4");
    for (const t of semuaTeks(card)) expect(t.replace(/\n/g, "")).not.toMatch(TAK_TAMPAK);
  });

  it.each([
    ["tautan ke SHA lain", (k: Record<string, unknown>) => (k.tautan_diff = `https://github.com/a/b/compare/${B}...${"3".repeat(40)}`)],
    ["tautan javascript:", (k: Record<string, unknown>) => (k.tautan_diff = "javascript:alert(1)")],
    ["tautan host lain", (k: Record<string, unknown>) => (k.tautan_diff = `https://github.com.evil.id/a/b/compare/${B}...${H}`)],
    ["tautan repo ..", (k: Record<string, unknown>) => (k.tautan_diff = `https://github.com/a/../compare/${B}...${H}`)],
    ["head_sha huruf besar", (k: Record<string, unknown>) => (k.head_sha = "A".repeat(40))],
    ["review.sha beda", (k: Record<string, unknown>) => ((k.review as Record<string, unknown>).sha = B)],
    ["ci kosong", (k: Record<string, unknown>) => (k.ci = [])],
    ["rincian kurang satu berkas", (k: Record<string, unknown>) => (k.rincian_sensitif = (k.rincian_sensitif as unknown[]).slice(1))],
    ["rincian status asing", (k: Record<string, unknown>) => (((k.rincian_sensitif as Record<string, unknown>[])[0].status = "R"))],
    ["mode bukan oktal", (k: Record<string, unknown>) => (((k.rincian_sensitif as Record<string, unknown>[])[0].mode_baru = "120000x"))],
    ["kode aneh tak sah", (k: Record<string, unknown>) => (((k.rincian_sensitif as Record<string, unknown>[])[0].aneh = ["<img>"]))],
    ["berkas ganda", (k: Record<string, unknown>) => (k.berkas_sensitif = [...(k.berkas_sensitif as string[]), (k.berkas_sensitif as string[])[0]])],
    ["pr 0", (k: Record<string, unknown>) => (k.pr = 0)],
    ["pr string", (k: Record<string, unknown>) => (k.pr = "42")],
  ])("%s → tak-dikenal", (_, ubah) => {
    const k = salin(FIX.sensitif);
    ubah(k);
    const card = kartuDari({ jenis: "sensitif", kartu: k });
    expect(takDikenal(card)).not.toBeNull();
    expect(bolehSetuju(card)).toBe(false);
  });

  it("kunci sensitif pada approval jenis lain → tak-dikenal", () => {
    expect(takDikenal(kartuDari({ jenis: "kontrak", kartu: FIX.sensitif }))).toMatch(/kunci tak dikenal/);
    expect(takDikenal(kartuDari({ jenis: "tunda", kartu: FIX.sensitif }))).not.toBeNull();
  });
});

// ── pembuat & bentuk dasar ──────────────────────────────────────────────────

describe("dibuat_peran dan mode toleran", () => {
  it("kartu system tetapi bentuk bebas (string / tanpa kriteria) → tak-dikenal", () => {
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: "Setujui?" }))).not.toBeNull();
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: { keputusan: "A?", konteks: "B" } }))).toMatch(/kriteria/);
    expect(takDikenal(kartuDari({ jenis: "tunda", kartu: { keputusan: "A?", konteks: "B" } }))).toMatch(/tunda/);
  });

  it("kunci terstruktur dari agent tetap divalidasi ketat dan peran dicatat", () => {
    const card = kartuDari({ jenis: "spec", dibuat_peran: "agent", kartu: FIX.spec });
    expect(card.struktur.kind).toBe("spec");
    expect(card.peran).toBe("agent");
  });

  it("kartu bebas agent/owner/null tanpa kunci terstruktur: toleran seperti dulu, tetapi di-escape", () => {
    for (const peran of ["agent", "owner", null, undefined] as const) {
      const card = kartuDari({
        jenis: "tunda",
        dibuat_peran: peran,
        kartu: { keputusan: `Lanjut ${RLO}tanpa skema?`, konteks: `baris1\nbaris2${ZWJ}`, opsi: ["A", 3, null] },
      });
      expect(card.struktur).toEqual({ kind: "umum" });
      expect(card.keputusan).toBe("Lanjut \\u{202E}tanpa skema?");
      expect(card.konteks).toBe("baris1\nbaris2\\u{200D}");
      expect(card.opsi).toEqual(["A", "3"]);
      expect(card.peran).toBe(peran ?? null);
      expect(bolehSetuju(card)).toBe(true);
    }
  });

  it("dibuat_peran tak dikenal → tak-dikenal", () => {
    const card = kartuDari({ dibuat_peran: "admin" as never, kartu: { keputusan: "x" } });
    expect(takDikenal(card)).toMatch(/dibuat_peran/);
  });

  it("bentuk approval rusak: tidak melempar, ID cadangan, tanpa Setuju maupun Tolak", () => {
    for (const rusak of [
      { id: "../../x" },
      { jenis: "rahasia" as never },
      { task: "T-1/../2" },
      { pending: "PND-1;x" },
      { gerbang: "semua" as never },
      { project: 7 as never },
    ]) {
      const card = kartuDari(rusak);
      expect(card.struktur.kind, JSON.stringify(rusak)).toBe("tak-dikenal");
      expect(bolehSetuju(card)).toBe(false);
    }
    const tanpaId = kartuDari({ id: "../../x" });
    expect(tanpaId.id).toBe("tak-dikenal-0");
    expect(idSah(tanpaId)).toBe(false);
    expect(setujuDiizinkan(tanpaId, "tolak")).toBe(false);
    const nol = toApprovalCard(null as never, { projectName: undefined, digest: undefined, openPending: [], indeks: 3 });
    expect(nol.id).toBe("tak-dikenal-3");
  });
});

describe("judul dari Cairn dinetralkan", () => {
  it("judul task / pending / proyek: kontrol, bidi, zero-width, U+2028 tampil terlihat", () => {
    const judul = `Hapus ${RLO}cod.exe${ZWSP}${LS}baris\nbaru`;
    const card = toApprovalCard(approval({ jenis: "tunda", pending: "PND-1", dibuat_peran: "agent", kartu: { keputusan: "x" } }), {
      projectName: `Proyek${ZWJ}A`,
      taskTitle: judul,
      digest: undefined,
      openPending: [
        { id: "PND-1", project: "PRJ-1", task_asal: "T-1", judul, alasan: "-", blocking_for: "rilis", status: "open", waivers: [], dibuat: "x" },
      ],
    });
    const harap = "Hapus \\u{202E}cod.exe\\u{200B}\\u{2028}baris\\u{000A}baru";
    expect(card.taskJudul).toBe(harap);
    expect(card.pending?.judul).toBe(harap);
    expect(card.proyek).toBe("Proyek\\u{200D}A");
  });

  it("judul sangat panjang tidak dipotong di model (pemotongan/pembungkusan urusan CSS)", () => {
    const panjang = "x".repeat(5000);
    const card = kartuDari({ jenis: "tunda", dibuat_peran: "agent", kartu: { keputusan: panjang } });
    expect(card.keputusan).toHaveLength(5000);
  });
});

// ── Review #13 S1 + catatan ─────────────────────────────────────────────────

describe("panjang teks dihitung per CODE POINT seperti daemon (review #13 S1)", () => {
  const EMOJI = c(0x1f600); // 2 unit UTF-16, 1 code point

  it("kriteria 600 emoji (1200 unit UTF-16, 600 code point) sah", () => {
    const k = salin(FIX.spec);
    k.kriteria = [EMOJI.repeat(600)];
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: k }))).toBeNull();
  });

  it("kriteria 1001 code point → tak-dikenal; tepat 1000 → sah", () => {
    const k = salin(FIX.spec);
    k.kriteria = [EMOJI.repeat(1000)];
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: k }))).toBeNull();
    k.kriteria = [EMOJI.repeat(1001)];
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: k }))).toMatch(/kriteria/);
  });

  it("judul rencana dan kriteria anak rencana: 200 / 1000 emoji sah, lebih → tak-dikenal", () => {
    const k = salin(FIX.spec);
    const r = k.rencana as { judul: string; anak: { kriteria: string[] }[] };
    r.judul = EMOJI.repeat(200);
    r.anak[0].kriteria = [EMOJI.repeat(1000)];
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: k }))).toBeNull();
    r.judul = EMOJI.repeat(201);
    expect(takDikenal(kartuDari({ jenis: "spec", kartu: k }))).toMatch(/rencana.judul/);
  });

  it("judul anak kontrak 200 emoji sah", () => {
    const k = salin(FIX.kontrak);
    (k.anak as { judul: string }[])[0].judul = EMOJI.repeat(200);
    const snap = salin(k.anak);
    const card = kartuDari({ jenis: "kontrak", kartu: k, anak: snap }, [task("T-7"), task("T-8")]);
    expect(takDikenal(card)).toBeNull();
  });
});

describe("catatan review #13", () => {
  it(`kartu bebas: opsi / pending_terkait dibatasi ${MAKS_DAFTAR_UMUM} entri`, () => {
    const banyak = Array.from({ length: 5000 }, (_, i) => `PND-${i + 1}`);
    const card = kartuDari({ jenis: "tunda", dibuat_peran: "agent", kartu: { keputusan: "x", opsi: banyak, pending_terkait: banyak } });
    expect(card.opsi).toHaveLength(MAKS_DAFTAR_UMUM);
    expect(card.pendingTerkait.length).toBeLessThanOrEqual(MAKS_DAFTAR_UMUM);
  });

  it("rapikanOverview: entri task/proyek/pending/antrean null atau rusak dibuang, tidak crash", () => {
    const rusak = {
      fetchedAt: "x",
      projects: [null, { id: "PRJ-1", nama: "K", tujuan: "", repo: null }, 7],
      tasks: [null, task("T-6"), { judul: "tanpa id" }, "T-7"],
      approvals: [approval(), null],
      digests: {},
      pending: { ok: true, data: [null, { id: "PND-1", project: "PRJ-1", task_asal: "T-6", judul: "p", alasan: "a", blocking_for: "task:T-6", status: "open", waivers: [], dibuat: "x" }] },
      queue: { ok: true, data: [null, { task: "T-6", project: "PRJ-1", repo: "a/b", branch: "b", base: "main", status: "ready", halted_by: null, alasan: null, depends_on: [], urutan: 1 }] },
    } as unknown as LedgerOverview;
    const r = rapikanOverview(rusak);
    expect(r.projects.map((p) => p.id)).toEqual(["PRJ-1"]);
    expect(r.tasks.map((t) => t.id)).toEqual(["T-6"]);
    expect(r.approvals).toHaveLength(2);
    if (!r.pending.ok || !r.queue.ok) throw new Error("seksi harus ok");
    expect(r.pending.data).toHaveLength(1);
    expect(r.queue.data).toHaveLength(1);
    expect(() => new Map(r.tasks.map((t) => [t.id, t]))).not.toThrow();
    expect(groupPending(r.pending.data, r.projects, r.tasks)).toHaveLength(1);
    expect(queueRows(r.queue.data, r.tasks)).toHaveLength(1);
    // Approval null tetap jadi kartu "tidak dikenal", bukan crash.
    const kartuNull = toApprovalCard(r.approvals[1], { projectName: undefined, digest: undefined, openPending: [], indeks: 1 });
    expect(kartuNull.struktur.kind).toBe("tak-dikenal");
  });

  it("rapikanOverview: seksi gagal tetap membawa error-nya", () => {
    const err = { ok: false as const, error: { kind: "timeout" as const, pesan: "habis" } };
    const r = rapikanOverview({ fetchedAt: "x", projects: [], tasks: [], approvals: [], digests: {}, pending: err, queue: err });
    expect(r.pending).toEqual(err);
    expect(r.queue).toEqual(err);
  });
});
