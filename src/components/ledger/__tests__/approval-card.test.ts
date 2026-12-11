import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ApprovalCard } from "@/components/ledger/approval-card";
import type { ApprovalCard as Card } from "@/lib/ledger/card";

const base: Card = {
  id: "APR-4",
  jenis: "tunda",
  task: "T-5",
  taskJudul: "Audit log login",
  pending: { id: "PND-2", judul: "Skema tabel audit" },
  gerbang: "task",
  proyek: "Kerangka",
  versi: "0123456789abcdef",
  digantikan: false,
  digantikanOleh: null,
  digest: { teks: "Hampir rilis.", sumber: "kartu" },
  keputusan: "Lanjutkan tanpa skema retensi?",
  konteks: "Menunggu legal.",
  opsi: ["Setuju", "Tolak"],
  dampak: "Pending tetap open.",
  pendingTerkait: ["PND-2"],
  dibuat: "2026-12-04T00:00:00.000Z",
  peran: "agent",
  struktur: { kind: "umum" },
};

const render = (card: Partial<Card> = {}) =>
  renderToStaticMarkup(createElement(ApprovalCard, { card: { ...base, ...card }, canDecide: true, decided: null, onDecide: () => {} }));

function section(html: string, testid: string): string {
  const start = html.indexOf(`data-testid="${testid}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</section>", start));
}

describe("ApprovalCard: sumber data dipisah", () => {
  it("blok 'Dari Cairn' memuat task + judul, pending + judul, dan gerbang", () => {
    const cairn = section(render(), "dari-cairn");
    expect(cairn).toContain("Dari Cairn");
    expect(cairn).toContain("T-5");
    expect(cairn).toContain("Audit log login");
    expect(cairn).toContain("PND-2");
    expect(cairn).toContain("Skema tabel audit");
    expect(cairn).toContain("Task (review)");
    // Isi kartu agent tidak bercampur ke blok Cairn.
    expect(cairn).not.toContain("Lanjutkan tanpa skema retensi?");
  });

  it("isi kartu berada di blok bertanda 'ditulis agent'", () => {
    const html = render();
    const agent = section(html, "ditulis-agent");
    expect(agent).toContain("ditulis agent");
    for (const teks of ["Lanjutkan tanpa skema retensi?", "Menunggu legal.", "Pending tetap open."]) expect(agent).toContain(teks);
    // Digest dari kartu juga diberi penanda.
    expect(html.split("ditulis agent").length - 1).toBeGreaterThanOrEqual(2);
  });

  it("tanpa task / pending / gerbang: tidak ada baris kosong menyesatkan", () => {
    const cairn = section(render({ task: null, taskJudul: null, pending: null, gerbang: null, jenis: "spec" }), "dari-cairn");
    expect(cairn).toContain("tanpa task");
    expect(cairn).not.toContain("Pending");
    expect(cairn).not.toContain("Gerbang");
  });

  it("judul tak diketahui ditulis apa adanya", () => {
    expect(section(render({ taskJudul: null }), "dari-cairn")).toContain("judul tak tersedia");
  });
});

describe("ApprovalCard: digantikan", () => {
  const tombol = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);

  it("kartu biasa: tidak ada label dan tombol keputusan aktif", () => {
    const html = render();
    expect(html).not.toContain('data-testid="digantikan"');
    expect(html).not.toContain("Digantikan");
    const b = tombol(html);
    expect(b).toHaveLength(2);
    for (const t of b) expect(t).not.toMatch(/\sdisabled(=|\s|>)/);
  });

  it("digantikan_oleh terisi: label 'Digantikan oleh APR-n' dan kedua tombol nonaktif walau data segar", () => {
    const html = render({ digantikan: true, digantikanOleh: "APR-9" });
    expect(html).toContain('data-testid="digantikan"');
    expect(html).toContain("Digantikan oleh APR-9");
    const b = tombol(html);
    expect(b).toHaveLength(2);
    for (const t of b) expect(t).toMatch(/\sdisabled(=|\s|>)/);
  });

  it("pengganti berbentuk tak dikenal: label umum, tombol tetap nonaktif", () => {
    const html = render({ digantikan: true, digantikanOleh: null });
    expect(html).toContain("Digantikan approval lebih baru");
    for (const t of tombol(html)) expect(t).toMatch(/\sdisabled(=|\s|>)/);
  });
});
