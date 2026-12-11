import { describe, expect, it } from "vitest";

import type { StatusPwa, TugasPwa } from "@/lib/seneschal/kontrak";
import { BATAS_BERHENTI_BARU_MS, dihitungDiBadge, jelaskanKode, ringkasAktivitas } from "@/lib/seneschal/tampilan";

const SEKARANG = Date.parse("2026-12-10T12:00:00.000Z");
const STATUS: StatusPwa = {
  jeda: { terjeda: false, sebab: null },
  harian: { maks: 20, sisa: 17, alasan: null },
  slot: [
    { slot: "p1", jenis: "pekerja", sesi: null },
    { slot: "p2", jenis: "pekerja", sesi: null },
    { slot: "rev", jenis: "reviewer", sesi: null },
    { slot: "plan", jenis: "perencana", sesi: null },
  ],
  anomaliSlot: false,
  waktu: "2026-12-10T12:00:00.000Z",
};
const umur = (ms: number) => new Date(SEKARANG - ms).toISOString();
const T = (o: Partial<TugasPwa>): TugasPwa => ({
  task: "T-7",
  status: "berhenti",
  slot: null,
  pr: null,
  head: null,
  diperbarui: umur(60_000),
  repo: "adamramadhn/seneschal",
  putaran: 0,
  kode: "PUTARAN_HABIS",
  ...o,
});
const berhenti = (tugas: TugasPwa[]) =>
  ringkasAktivitas(STATUS, tugas, SEKARANG).rincian.find((r) => r.status === "berhenti")?.n ?? 0;

describe("badge Berhenti: hanya berhenti ≤ 24 jam", () => {
  it("konstanta 24 jam", () => {
    expect(BATAS_BERHENTI_BARU_MS).toBe(86_400_000);
  });

  it("batas: tepat 24 jam dihitung, 24 jam + 1 ms tidak", () => {
    expect(dihitungDiBadge(T({ diperbarui: umur(BATAS_BERHENTI_BARU_MS) }), SEKARANG)).toBe(true);
    expect(dihitungDiBadge(T({ diperbarui: umur(BATAS_BERHENTI_BARU_MS + 1) }), SEKARANG)).toBe(false);
    expect(dihitungDiBadge(T({ diperbarui: umur(BATAS_BERHENTI_BARU_MS - 1) }), SEKARANG)).toBe(true);
  });

  it("berhenti berhari-hari lalu (mis. T-2/T-3) tidak masuk badge; berhenti baru masuk", () => {
    const lama = [T({ task: "T-2", diperbarui: umur(3 * 86_400_000) }), T({ task: "T-3", diperbarui: umur(5 * 86_400_000) })];
    expect(berhenti(lama)).toBe(0);
    expect(ringkasAktivitas(STATUS, lama, SEKARANG)).toMatchObject({ teks: "Menganggur", rincian: [] });
    expect(berhenti([...lama, T({ task: "T-9", diperbarui: umur(3_600_000) })])).toBe(1);
  });

  it("status lain tak terpengaruh umur", () => {
    const tua = umur(30 * 86_400_000);
    const r = ringkasAktivitas(STATUS, [T({ status: "menunggu_pemilik", diperbarui: tua, kode: null }), T({ task: "T-8", status: "antre", diperbarui: tua, kode: null })], SEKARANG);
    expect(r.pemilik).toBe(1);
    expect(r.rincian.map((x) => [x.status, x.n])).toEqual([
      ["menunggu_pemilik", 1],
      ["antre", 1],
    ]);
  });

  it("TASK_DIBATALKAN (ditutup pemilik) tidak dihitung walau baru; kode lain dihitung", () => {
    expect(dihitungDiBadge(T({ kode: "TASK_DIBATALKAN" }), SEKARANG)).toBe(false);
    expect(dihitungDiBadge(T({ kode: null }), SEKARANG)).toBe(true);
    expect(dihitungDiBadge(T({ kode: "HALTED:CAIRN_HALTED" }), SEKARANG)).toBe(true);
    expect(jelaskanKode("TASK_DIBATALKAN")).toMatchObject({ dikenal: true });
  });

  it("diperbarui tak terbaca / masa depan (selisih jam) tetap dihitung", () => {
    expect(dihitungDiBadge(T({ diperbarui: "bukan-waktu" }), SEKARANG)).toBe(true);
    expect(dihitungDiBadge(T({ diperbarui: umur(-3_600_000) }), SEKARANG)).toBe(true);
  });

  it("tanpa argumen jam memakai Date.now (panel lama tetap jalan)", () => {
    const baru = T({ diperbarui: new Date().toISOString() });
    expect(ringkasAktivitas(STATUS, [baru]).rincian.map((x) => x.status)).toEqual(["berhenti"]);
  });
});
