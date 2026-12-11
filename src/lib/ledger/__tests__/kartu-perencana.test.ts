import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bolehSetuju, toApprovalCard } from "@/lib/ledger/card";
import type { CairnApproval, CairnTask } from "@/lib/ledger/types";

/**
 * Fixture = keluaran ASLI jalur arahan v3 seneschal (PR "PWA v3: arahan baru", tes ujung ke ujung
 * `daemon-siklus.test.ts`, `SENESCHAL_TULIS_KARTU_PERENCANA=<berkas>`): permintaan PWA → perencana (agent
 * stub) → `terapkanRencana` ke Cairn lokal (token system) → approval spec + kontrak + task induk apa adanya.
 */
const FIX = JSON.parse(readFileSync(path.join(__dirname, "fixtures/kartu-perencana.json"), "utf8")) as {
  spec: CairnApproval;
  kontrak: CairnApproval;
  task: CairnTask;
};

const kartu = (a: CairnApproval) =>
  toApprovalCard(a, {
    projectName: "Seneschal",
    digest: undefined,
    openPending: [],
    tasks: new Map([[FIX.task.id, FIX.task]]),
    indeks: 0,
  });

describe("kartu perencana (arahan v3) di renderer /ledger", () => {
  it("spec dari perencana: terstruktur (kriteria + rencana), bisa disetujui pemilik", () => {
    expect(FIX.spec).toMatchObject({ jenis: "spec", status: "waiting", dibuat_peran: "system", task: FIX.task.id });
    const c = kartu(FIX.spec);
    if (c.struktur.kind !== "spec") throw new Error(c.struktur.kind === "tak-dikenal" ? c.struktur.alasan : c.struktur.kind);
    expect(c.struktur.kriteria).toEqual(["fitur ada"]);
    expect(c.struktur.rencana?.judul).toBe('"Tambah fitur"');
    expect(c.struktur.rencana?.anak).toEqual([]);
    expect(bolehSetuju(c)).toBe(true);
  });

  it("kontrak dari perencana: cakupan dari kartu, snapshot anak kosong, bisa disetujui pemilik", () => {
    expect(FIX.kontrak).toMatchObject({ jenis: "kontrak", status: "waiting", dibuat_peran: "system", task: FIX.task.id });
    const c = kartu(FIX.kontrak);
    if (c.struktur.kind !== "kontrak") throw new Error(c.struktur.kind === "tak-dikenal" ? c.struktur.alasan : c.struktur.kind);
    expect(c.struktur.cakupan).toEqual({ berkas: ['"src/**"', '"packages/fitur/**"'], maksBaris: 200, bawaan: false });
    expect(c.struktur.anak).toEqual([]);
    expect(bolehSetuju(c)).toBe(true);
  });
});
