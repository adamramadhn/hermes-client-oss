import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ApprovalCard } from "@/components/ledger/approval-card";
import { PendingSection } from "@/components/ledger/pending-section";
import { QueueSection } from "@/components/ledger/queue-section";
import { toApprovalCard } from "@/lib/ledger/card";
import type { CairnApproval, CairnPending, CairnQueueItem, CairnTask } from "@/lib/ledger/types";

/** Keluaran asli daemon Seneschal (lihat src/lib/ledger/__tests__/kartu-seneschal.test.ts). */
const FIX = JSON.parse(
  readFileSync(path.join(__dirname, "../../../lib/ledger/__tests__/fixtures/kartu-daemon.json"), "utf8")
) as Record<"spec" | "kontrak" | "sensitif", Record<string, unknown>>;

const c = (n: number) => String.fromCodePoint(n);
const RLO = c(0x202e);
const ZWJ = c(0x200d);
const LS = c(0x2028);
/** Karakter tak tampak mentah tidak boleh muncul di HTML. */
const TAK_TAMPAK = /[\u0000-\u0009\u000B-\u001F\p{Cf}\p{Zl}\p{Zp}]/u;

function approval(over: Partial<CairnApproval>): CairnApproval {
  return {
    id: "APR-21",
    project: "PRJ-1",
    task: "T-6",
    jenis: "spec",
    kartu: {},
    status: "waiting",
    keputusan: null,
    catatan: null,
    pending: null,
    gerbang: null,
    dibuat: "2026-12-07T00:00:00.000Z",
    dibuat_peran: "system",
    anak: null,
    ...over,
  };
}

const task = (id: string, over: Partial<CairnTask> = {}): CairnTask => ({
  id,
  project: "PRJ-1",
  judul: id,
  repo: "r",
  status: "build",
  alasan_blocked: [],
  depends_on: [],
  induk: "T-6",
  warisan_dicabut: false,
  ...over,
});

function render(a: Partial<CairnApproval>, opts: { tasks?: CairnTask[]; taskTitle?: string } = {}) {
  const card = toApprovalCard(approval(a), {
    projectName: "Kerangka",
    taskTitle: opts.taskTitle ?? "Reset sandi",
    digest: undefined,
    openPending: [],
    tasks: new Map((opts.tasks ?? []).map((t) => [t.id, t])),
    indeks: 0,
  });
  return renderToStaticMarkup(createElement(ApprovalCard, { card, canDecide: true, decided: null, onDecide: () => {} }));
}

const tombol = (html: string) => [...html.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
const adaSetuju = (html: string) => tombol(html).some((b) => b.includes("Setuju"));
const adaTolak = (html: string) => tombol(html).some((b) => b.includes("Tolak"));

describe("ApprovalCard: kartu spec daemon", () => {
  const html = render({ jenis: "spec", kartu: FIX.spec });

  it("kriteria bernomor + rencana, label dibuat daemon", () => {
    expect(html).toContain('data-jenis="spec"');
    expect(html).toContain('data-testid="kriteria"');
    expect(html).toContain("Tautan reset berlaku 30 menit");
    expect(html).toContain("Judul \\u{202E}gpj.exe aman");
    expect(html).toContain('data-testid="rencana"');
    expect(html).toContain("daemon Seneschal (system)");
    expect(html).toContain("ditulis daemon");
    expect(adaSetuju(html)).toBe(true);
  });

  it("tidak ada karakter bidi/kontrol mentah di HTML", () => {
    expect(html).not.toMatch(TAK_TAMPAK);
  });

  it("teks kartu: whitespace-pre-line + pembungkus baris panjang; \\n konteks tetap ada", () => {
    expect(html).toMatch(/<dd class="[^"]*whitespace-pre-line[^"]*\[overflow-wrap:anywhere\]/);
    expect(html).toContain("Kriteria penerimaan:\n1. Tautan reset");
  });
});

describe("ApprovalCard: kartu kontrak daemon", () => {
  const html = render(
    { jenis: "kontrak", kartu: FIX.kontrak, anak: JSON.parse(JSON.stringify(FIX.kontrak.anak)) },
    { tasks: [task("T-7"), task("T-8", { status: "merged" })] }
  );

  it("cakupan (glob dikutip) dan snapshot anak dengan status warisan", () => {
    expect(html).toContain('data-jenis="kontrak"');
    expect(html).toContain("&quot;src/auth/**&quot;");
    expect(html).toContain("maks 300 baris");
    expect(html).toContain('data-testid="snapshot-anak"');
    expect(html).toContain('data-warisan="mewarisi"');
    expect(html).toContain('data-warisan="merged"');
    expect(html).toContain("&quot;API \\u{202E}token&quot;");
    expect(html).not.toMatch(TAK_TAMPAK);
  });
});

describe("ApprovalCard: kartu sensitif daemon", () => {
  const H = "1".repeat(40);
  const B = "2".repeat(40);
  const html = render({ jenis: "sensitif", kartu: FIX.sensitif });

  it("PR, SHA penuh, berkas per SHA, aneh, satu tautan compare tervalidasi", () => {
    expect(html).toContain('data-jenis="sensitif"');
    expect(html).toContain("#42");
    expect(html).toContain(`data-testid="head-sha" class="font-mono text-[12px] break-all">${H}</dd>`);
    expect(html).toContain(`Berkas sensitif pada <span class="font-mono normal-case">${H.slice(0, 12)}</span>`);
    expect(html).toContain("A &quot;src/a\\u{202E}b.ts&quot;");
    expect(html).toContain("⚠ aneh: PATH_KONTROL");
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.filter((h) => h.startsWith("https://"))).toEqual([`https://github.com/adamramadhn/hermes-client/compare/${B}...${H}`]);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(TAK_TAMPAK);
  });

  it("tautan_diff dipalsukan → kartu tidak dikenal, tanpa tautan dan tanpa Setuju", () => {
    const k = JSON.parse(JSON.stringify(FIX.sensitif)) as Record<string, unknown>;
    k.tautan_diff = "javascript:alert(1)";
    const bad = render({ jenis: "sensitif", kartu: k });
    expect(bad).toContain('data-testid="kartu-tak-dikenal"');
    expect(bad).toContain("Kartu tidak dikenal");
    expect(bad).not.toContain("javascript:");
    expect(adaSetuju(bad)).toBe(false);
    expect(adaTolak(bad)).toBe(true);
  });
});

describe("ApprovalCard: kartu tidak dikenal / pembuat", () => {
  it("system + bentuk asing → peringatan, Setuju tidak dirender", () => {
    const html = render({ jenis: "kontrak", kartu: { keputusan: "x", konteks: "y", cakupan: "semua" } });
    expect(html).toContain("Kartu tidak dikenal");
    expect(html).not.toContain('data-testid="terstruktur"');
    expect(adaSetuju(html)).toBe(false);
  });

  it("kunci terstruktur buatan agent: dirender dengan peringatan 'bukan daemon'", () => {
    const html = render({ jenis: "spec", dibuat_peran: "agent", kartu: FIX.spec });
    expect(html).toContain("bukan daemon");
    expect(html).toContain("ditulis agent");
  });

  it("dibuat_peran null → 'pembuat tak diketahui'", () => {
    const html = render({ jenis: "tunda", dibuat_peran: null, kartu: { keputusan: "Lanjut?" } });
    expect(html).toContain("pembuat tak diketahui");
    expect(adaSetuju(html)).toBe(true);
  });
});

describe("escape judul + baris panjang", () => {
  it("judul task berisi bidi/ZWJ/U+2028/\\n tampil ber-escape", () => {
    const html = render(
      { jenis: "tunda", dibuat_peran: "agent", kartu: { keputusan: "x" } },
      { taskTitle: `Bayar ${RLO}gnp.exe${ZWJ}${LS}\nlagi` }
    );
    expect(html).toContain("Bayar \\u{202E}gnp.exe\\u{200D}\\u{2028}\\u{000A}lagi");
    expect(html).not.toMatch(TAK_TAMPAK);
  });

  it("judul sangat panjang utuh dan dibungkus (overflow-wrap:anywhere), bukan melebar", () => {
    const panjang = "Judul".repeat(400);
    const html = render({ jenis: "tunda", dibuat_peran: "agent", kartu: { keputusan: "x" } }, { taskTitle: panjang });
    expect(html).toContain(panjang);
    expect(html).toMatch(/<dd class="min-w-0 whitespace-pre-line break-words \[overflow-wrap:anywhere\]"><span class="font-mono text-\[12px\]">T-6<\/span>/);
  });

  it("seksi pending dan antrean menetralkan judul/alasan dari Cairn", () => {
    const judul = `Skema ${RLO}lqs.exe`;
    const pending: CairnPending = {
      id: "PND-3",
      project: "PRJ-1",
      task_asal: "T-1",
      judul,
      alasan: `alasan${LS}lain\nbaris2`,
      blocking_for: "task:T-6",
      status: "open",
      waivers: [],
      dibuat: "x",
    };
    const tasks = [task("T-6", { judul, induk: null })];
    const p = renderToStaticMarkup(
      createElement(PendingSection, { pending: { ok: true, data: [pending] }, projects: [{ id: "PRJ-1", nama: `Proyek${ZWJ}`, tujuan: "", repo: null }], tasks })
    );
    expect(p).toContain("Skema \\u{202E}lqs.exe");
    expect(p).toContain("alasan\\u{2028}lain\nbaris2");
    expect(p).toContain("Proyek\\u{200D}");
    expect(p).not.toMatch(TAK_TAMPAK);

    const item: CairnQueueItem = {
      task: "T-6",
      project: "PRJ-1",
      repo: "a/b",
      branch: `seneschal/T-6${ZWJ}`,
      base: "main",
      status: "halted",
      halted_by: null,
      alasan: `CI ${RLO}merah`,
      depends_on: [],
      urutan: 1,
    };
    const q = renderToStaticMarkup(createElement(QueueSection, { queue: { ok: true, data: [item] }, tasks }));
    expect(q).toContain("Skema \\u{202E}lqs.exe");
    expect(q).toContain("seneschal/T-6\\u{200D}");
    expect(q).toContain("CI \\u{202E}merah");
    expect(q).not.toMatch(TAK_TAMPAK);
  });
});
