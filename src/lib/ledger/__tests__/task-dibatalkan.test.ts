import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { TaskSection } from "@/components/ledger/task-section";
import { cancelConflictNotice, submitCancel } from "@/lib/ledger/cancel-flow";
import { bisaDitutup, MAKS_ALASAN_BATAL, validasiAlasan } from "@/lib/ledger/task-cancel";
import type { CairnPending, CairnProject, CairnTask } from "@/lib/ledger/types";
import { groupPending, rapikanOverview, taskGroups } from "@/lib/ledger/view";

const t = (id: string, o: Partial<CairnTask> = {}): CairnTask => ({
  id,
  project: "PRJ-2",
  judul: `Judul ${id}`,
  repo: "adamramadhn/seneschal",
  status: "spec",
  alasan_blocked: [],
  depends_on: [],
  ...o,
});
const PROJ: CairnProject[] = [{ id: "PRJ-2", nama: "Seneschal", tujuan: "x", repo: "adamramadhn/seneschal" }];

describe("validasiAlasan (sama dengan Cairn)", () => {
  it("trim, wajib, batas, satu baris tanpa kontrol/bidi", () => {
    expect(validasiAlasan("  duplikat  ")).toEqual({ ok: true, alasan: "duplikat" });
    expect(validasiAlasan("a".repeat(MAKS_ALASAN_BATAL)).ok).toBe(true);
    expect(validasiAlasan("Duplikat 👍 مكرر").ok).toBe(true);
    for (const x of ["", "  ", "a".repeat(MAKS_ALASAN_BATAL + 1), "a\nb", "a\tb", "a\u0000", "a\u0085", "a b", "a‮b", "a⁦b", 5, null]) {
      expect(validasiAlasan(x).ok).toBe(false);
    }
  });

  it("bisaDitutup: hanya status non-akhir yang dikenal", () => {
    for (const s of ["spec", "desain", "kontrak", "build", "review", "blocked"] as const) expect(bisaDitutup({ status: s })).toBe(true);
    for (const s of ["merged", "dibatalkan", "baru-x"]) expect(bisaDitutup({ status: s as CairnTask["status"] })).toBe(false);
  });
});

describe("taskGroups", () => {
  it("aktif urut ID; dibatalkan terpisah, terbaru dulu; merged tidak tampil; status tak dikenal tetap aktif", () => {
    const g = taskGroups(
      [
        t("T-10"),
        t("T-2", { status: "dibatalkan", alasan_dibatalkan: "duplikat", diperbarui: "2026-12-10T01:00:00.000Z" }),
        t("T-3", { status: "dibatalkan", alasan_dibatalkan: "duplikat", diperbarui: "2026-12-10T02:00:00.000Z" }),
        t("T-4", { status: "merged" }),
        t("T-9", { status: "blocked" }),
        t("T-11", { status: "status-masa-depan" as CairnTask["status"], project: "PRJ-99" }),
      ],
      PROJ
    );
    expect(g.aktif.map((r) => r.task.id)).toEqual(["T-9", "T-10", "T-11"]);
    expect(g.aktif.map((r) => r.proyek)).toEqual(["Seneschal", "Seneschal", "PRJ-99"]);
    expect(g.dibatalkan.map((r) => r.task.id)).toEqual(["T-3", "T-2"]);
  });

  it("Cairn lama (tanpa alasan_dibatalkan/diperbarui) tidak crash", () => {
    const g = taskGroups([t("T-1"), t("T-2", { status: "dibatalkan" })], PROJ);
    expect(g.dibatalkan).toHaveLength(1);
  });
});

describe("pending task:X dengan X dibatalkan", () => {
  it("tidak menahan rilis; mark membawa taskDibatalkan", () => {
    const p: CairnPending = {
      id: "PND-1",
      project: "PRJ-2",
      task_asal: "T-5",
      judul: "sisa",
      alasan: "nanti",
      blocking_for: "task:T-2",
      status: "open",
      waivers: [],
      dibuat: "2026-12-01T00:00:00.000Z",
    };
    const aktif = groupPending([p], PROJ, [t("T-2")])[0].rows[0];
    expect(aktif).toMatchObject({ holdsRelease: true, mark: { kind: "task", taskDibatalkan: false } });
    const batal = groupPending([p], PROJ, [t("T-2", { status: "dibatalkan", alasan_dibatalkan: "x" })])[0].rows[0];
    expect(batal).toMatchObject({ holdsRelease: false, mark: { kind: "task", taskDibatalkan: true } });
  });
});

describe("TaskSection", () => {
  const render = (tasks: CairnTask[], canClose = true) =>
    renderToStaticMarkup(createElement(TaskSection, { tasks, projects: PROJ, canClose, onClose: () => {} }));

  it("tombol Tutup task hanya untuk task aktif yang bisa ditutup; dibatalkan dengan alasan di daftar terpisah", () => {
    const html = render([
      t("T-1"),
      t("T-2", { status: "dibatalkan", alasan_dibatalkan: "Duplikat pilot <b>x</b>" }),
      t("T-4", { status: "merged" }),
    ]);
    expect(html.match(/>Tutup task</g)).toHaveLength(1);
    expect(html).toContain('aria-label="Tutup task T-1"');
    expect(html).toContain('data-testid="task-T-1"');
    expect(html).not.toContain('data-testid="task-T-2"');
    expect(html).not.toContain("T-4");
    expect(html).toContain('data-testid="task-dibatalkan"');
    expect(html).toContain("Alasan: Duplikat pilot &lt;b&gt;x&lt;/b&gt;");
  });

  it("data basi → tombol nonaktif", () => {
    expect(render([t("T-1")], false)).toMatch(/<button[^>]*disabled[^>]*>Tutup task/);
  });

  it("render tetap jalan dengan status tak dikenal dan teks berkarakter kontrol (di-escape)", () => {
    const html = render([t("T-1", { status: "x-baru" as CairnTask["status"], judul: "a‮b" })]);
    expect(html).not.toContain("Tutup task");
    expect(html).not.toContain("‮");
  });

  it("rapikanOverview membiarkan task dibatalkan", () => {
    const o = rapikanOverview({
      fetchedAt: "x",
      projects: PROJ,
      tasks: [t("T-2", { status: "dibatalkan", alasan_dibatalkan: "d" })],
      approvals: [],
      digests: {},
      pending: { ok: true, data: [] },
      queue: { ok: true, data: [] },
    });
    expect(o.tasks).toHaveLength(1);
  });
});

describe("submitCancel", () => {
  it("alasan tidak sah → error tanpa kirim", async () => {
    const post = vi.fn();
    expect(await submitCancel("T-2", "  ", "hc-kunci-0001", post)).toMatchObject({ kind: "error" });
    expect(post).not.toHaveBeenCalled();
  });

  it("sukses → done dengan alasan ter-trim dan kunci yang sama", async () => {
    const post = vi.fn(async () => ({ ok: true as const, data: { task: t("T-2", { status: "dibatalkan" }), replayed: false } }));
    expect(await submitCancel("T-2", " duplikat ", "hc-kunci-0001", post)).toMatchObject({ kind: "done" });
    expect(post).toHaveBeenCalledWith("T-2", "duplikat", "hc-kunci-0001");
  });

  it("409 → reload dengan penjelasan aturan + pesan Cairn (tanpa retry)", async () => {
    const post = vi.fn(async () => ({
      ok: false as const,
      error: { kind: "conflict" as const, pesan: "task T-2 masih punya anak aktif (T-3)", aturan: "anak_aktif" as const },
    }));
    const r = await submitCancel("T-2", "duplikat", "hc-kunci-0001", post);
    expect(r).toEqual({ kind: "reload", pesan: expect.stringContaining("tutup anaknya dulu") });
    expect(r.kind === "reload" && r.pesan).toContain("T-3");
    expect(post).toHaveBeenCalledTimes(1);
    expect(cancelConflictNotice({ kind: "conflict", pesan: "x" })).toBe("x");
  });

  it("galat lain → error dengan pesan", async () => {
    const post = vi.fn(async () => ({ ok: false as const, error: { kind: "notfound" as const, pesan: "perlu Cairn skema 4" } }));
    expect(await submitCancel("T-2", "duplikat", "hc-kunci-0001", post)).toEqual({ kind: "error", pesan: "perlu Cairn skema 4" });
  });
});
