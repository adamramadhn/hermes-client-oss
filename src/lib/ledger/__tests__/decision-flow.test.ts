import { describe, expect, it, vi } from "vitest";

import { buildDecisionInput, conflictNotice, needsAppReload, submitDecision } from "@/lib/ledger/decision-flow";
import type { LedgerResult } from "@/lib/ledger/client";
import { PESAN_VERSI_WAJIB, type CairnApproval, type DecisionInput, type DecisionResult, type LedgerError } from "@/lib/ledger/types";

const VERSI = "0123456789abcdef";
const approval = { id: "APR-1" } as CairnApproval;
const sukses: LedgerResult<DecisionResult> = { ok: true, data: { approval, replayed: false } };
const gagal = (error: LedgerError): LedgerResult<DecisionResult> => ({ ok: false, error });

describe("buildDecisionInput", () => {
  it("menyertakan versi kartu dan catatan yang dipangkas", () => {
    expect(buildDecisionInput({ versi: VERSI }, "tolak", "  tidak  ")).toEqual({ keputusan: "tolak", catatan: "tidak", versi: VERSI });
  });
  it("kartu tanpa versi: kunci versi tidak ada sama sekali", () => {
    const input = buildDecisionInput({ versi: null }, "setuju", "");
    expect(input).toEqual({ keputusan: "setuju" });
    expect("versi" in input).toBe(false);
    expect("catatan" in input).toBe(false);
  });
});

describe("submitDecision", () => {
  it("sukses → done; request membawa versi dan Idempotency-Key", async () => {
    const post = vi.fn<(id: string, input: DecisionInput, key: string) => Promise<LedgerResult<DecisionResult>>>(async () => sukses);
    const r = await submitDecision({ id: "APR-1", versi: VERSI }, "setuju", "", "hc-kunci-1", post);
    expect(r.kind).toBe("done");
    expect(post).toHaveBeenCalledExactlyOnceWith("APR-1", { keputusan: "setuju", versi: VERSI }, "hc-kunci-1");
  });

  it.each([
    ["versi_basi", "approval APR-1 sudah berubah sejak dilihat"],
    ["digantikan", "approval APR-1 sudah digantikan APR-2"],
    ["bukan_waiting", "APR-1 sudah diputuskan oleh owner:lain (setuju)"],
  ] as const)("409 %s → reload dengan pesan jelas; TIDAK ada percobaan ulang", async (aturan, pesan) => {
    const post = vi.fn(async () => gagal({ kind: "conflict", pesan, aturan }));
    const r = await submitDecision({ id: "APR-1", versi: VERSI }, "setuju", "", "hc-kunci-1", post);
    expect(r.kind).toBe("reload");
    if (r.kind === "reload") {
      expect(r.pesan).toContain("Data berubah — dimuat ulang");
      expect(r.pesan).toContain(pesan);
    }
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("409 dari Cairn lama (tanpa aturan) juga memuat ulang", async () => {
    const post = vi.fn(async () => gagal({ kind: "conflict", pesan: "bentrok" }));
    expect((await submitDecision({ id: "APR-1", versi: null }, "setuju", "", "k", post)).kind).toBe("reload");
  });

  it("galat lain (422, jaringan) → error apa adanya, tanpa reload", async () => {
    for (const error of [
      { kind: "validation", pesan: "catatan wajib untuk Tolak" },
      { kind: "unreachable", pesan: "Server tak terjangkau (offline?)" },
      { kind: "timeout", pesan: "Permintaan ke server habis waktu" },
    ] as const) {
      const post = vi.fn(async () => gagal(error));
      const r = await submitDecision({ id: "APR-1", versi: VERSI }, "setuju", "", "k", post);
      expect(r).toEqual({ kind: "error", pesan: error.pesan });
      expect(post).toHaveBeenCalledTimes(1);
    }
  });
});

describe("422 versi_wajib (JS lama ter-cache)", () => {
  it("→ app-reload dengan petunjuk 'Aplikasi perlu dimuat ulang'; TIDAK ada percobaan ulang", async () => {
    const post = vi.fn(async () => gagal({ kind: "validation", pesan: "versi wajib dikirim saat memutuskan approval", aturan: "versi_wajib" }));
    const r = await submitDecision({ id: "APR-1", versi: null }, "setuju", "", "k", post);
    expect(r).toEqual({ kind: "app-reload", pesan: PESAN_VERSI_WAJIB });
    expect(PESAN_VERSI_WAJIB).toMatch(/^Aplikasi perlu dimuat ulang/);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("needsAppReload hanya untuk aturan versi_wajib", () => {
    expect(needsAppReload({ kind: "validation", pesan: "x", aturan: "versi_wajib" })).toBe(true);
    expect(needsAppReload({ kind: "validation", pesan: "catatan wajib untuk Tolak" })).toBe(false);
    expect(needsAppReload({ kind: "conflict", pesan: "x", aturan: "versi_basi" })).toBe(false);
  });
});

describe("conflictNotice", () => {
  it("diawali 'Data berubah — dimuat ulang.' lalu rincian", () => {
    expect(conflictNotice({ kind: "conflict", pesan: "APR-1 sudah digantikan APR-2" })).toBe("Data berubah — dimuat ulang. APR-1 sudah digantikan APR-2");
  });
});
