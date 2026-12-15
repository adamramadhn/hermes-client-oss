import { afterEach, describe, expect, it, vi } from "vitest";

import { ambilKuota, kirimAmbang } from "@/lib/seneschal/browser";
import type { KuotaPwa } from "@/lib/seneschal/kontrak";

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

const jawab = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
afterEach(() => vi.unstubAllGlobals());

describe("B1: browser memvalidasi ulang kuota (baca & tulis)", () => {
  it("ambilKuota: kuota sah → ok; GET ke /api/seneschal/kuota", async () => {
    jawab(200, { ok: true, kuota: K });
    expect(await ambilKuota()).toEqual({ ok: true, data: K });
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/seneschal/kuota");
  });
  it.each([
    ["ambang di atas plafon", { ...K, ambang: 90 }],
    ["tipe salah", { ...K, plafon: "80" }],
    ["bukan objek", "x"],
    ["tanpa kuota", undefined],
  ])("ambilKuota: kuota tak sah (%s) → JAWABAN_TIDAK_VALID", async (_n, kuota) => {
    jawab(200, { ok: true, kuota });
    expect(await ambilKuota()).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
  });
  it("kirimAmbang: POST JSON {ambang}; jawaban kuota tak sah ditolak", async () => {
    jawab(200, { ok: true, kuota: K });
    expect((await kirimAmbang(70)).ok).toBe(true);
    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ ambang: 70 }));
    jawab(200, { ok: true, kuota: { ...K, status: "aneh" } });
    expect(await kirimAmbang(70)).toMatchObject({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
  });
});

describe("B2: kuota pada badan galat (hasil tidak pasti) divalidasi ulang", () => {
  it("kuota sah ikut, pasti:false dipertahankan", async () => {
    jawab(504, { ok: false, galat: "BATAS_WAKTU", pesan: "Tak pasti.", pasti: false, kuota: K });
    expect(await kirimAmbang(70)).toEqual({ ok: false, galat: "BATAS_WAKTU", pesan: "Tak pasti.", pasti: false, kuota: K });
  });
  it("kuota null (gagal dibaca server) → null; kuota tak sah dibuang (tidak pernah dipakai)", async () => {
    jawab(504, { ok: false, galat: "BATAS_WAKTU", pesan: "Tak pasti.", pasti: false, kuota: null });
    expect(await kirimAmbang(70)).toMatchObject({ ok: false, kuota: null });
    jawab(504, { ok: false, galat: "BATAS_WAKTU", pesan: "Tak pasti.", pasti: false, kuota: { ...K, ambang: 99 } });
    const r = await kirimAmbang(70);
    expect(r.ok).toBe(false);
    expect(r.ok === false && "kuota" in r).toBe(false);
  });
  it("badan galat bukan JSON → HTTP_<status>; sesi habis (401) → SESI_HABIS; fetch gagal → JARINGAN", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
    expect(await kirimAmbang(70)).toMatchObject({ galat: "HTTP_502" });
    jawab(401, {});
    expect(await ambilKuota()).toMatchObject({ galat: "SESI_HABIS" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("x"))));
    expect(await ambilKuota()).toMatchObject({ galat: "JARINGAN" });
  });
});
