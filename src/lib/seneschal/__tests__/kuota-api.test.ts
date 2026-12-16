import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { GET, POST } from "@/app/api/seneschal/kuota/route";
import { handleAturAmbang, handleKuota, uraiAmbang } from "@/lib/seneschal/handler";
import { aturAmbang, bacaKuota, panggil } from "@/lib/seneschal/klien";
import {
  ambangSah,
  barisKuota,
  barisPermintaan,
  hasilSah,
  KODE_DAEMON,
  kuotaSah,
  OP_KUOTA,
  uraiAmplop,
  VERSI_DIDUKUNG,
  VERSI_KUOTA,
  type KuotaPwa,
} from "@/lib/seneschal/kontrak";

const dirs: string[] = [];
const servers: net.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function daemon(jawab: (baris: string) => string | null): Promise<{ path: string; diterima: string[] }> {
  const d = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "sn-kq-"));
  dirs.push(d);
  const p = path.join(d, "pwa.sock");
  const diterima: string[] = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (x) => {
      buf += x.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const baris = buf.slice(0, i);
        buf = buf.slice(i + 1);
        diterima.push(baris);
        const out = jawab(baris);
        if (typeof out === "string") sock.write(out);
      }
    });
    sock.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(p, r));
  return { path: p, diterima };
}
const urai = (b: string) => JSON.parse(b) as { v: number; id: string; op: string; arg?: unknown };
const ok = (hasil: unknown) => (b: string) => `${JSON.stringify({ v: urai(b).v, id: urai(b).id, ok: true, hasil })}\n`;
const galat = (kode: string, v?: number) => (b: string) => `${JSON.stringify({ v: v ?? urai(b).v, id: urai(b).id, ok: false, galat: kode })}\n`;
/** Daemon v3 (lama): v4 → VERSI_TIDAK_DIDUKUNG beramplop v1, op tidak dijalankan. */
const daemonV3 = (b: string) => (urai(b).v === 4 ? galat("VERSI_TIDAK_DIDUKUNG", 1)(b) : ok({})(b));

const KUOTA: KuotaPwa = {
  terbaca: true,
  utilisasiPersen: 71.3,
  resetsAt: "2026-12-14T09:00:00.000Z",
  umurBacaanMs: 1500,
  ambang: 60,
  ambangTersimpan: 60,
  plafon: 80,
  status: "ambang",
  jedaManual: false,
  probeSisaHariIni: 20,
  probeMaksHarian: 24,
};
const TAK_TERBACA: KuotaPwa = { ...KUOTA, terbaca: false, utilisasiPersen: null, resetsAt: null, umurBacaanMs: null, status: "tak_terbaca" };
const salin = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("kontrak v4: kuotaSah (aturan daemon)", () => {
  it("menerima bentuk sah (terbaca, tak terbaca tanpa bacaan, tak terbaca dengan bacaan basi, normal, ambang < plafon)", () => {
    expect(kuotaSah(KUOTA)).toBe(true);
    expect(kuotaSah(TAK_TERBACA)).toBe(true);
    expect(kuotaSah({ ...KUOTA, terbaca: false, status: "tak_terbaca", umurBacaanMs: 400_000 })).toBe(true);
    expect(kuotaSah({ ...KUOTA, status: "normal", utilisasiPersen: 0 })).toBe(true);
    expect(kuotaSah({ ...KUOTA, utilisasiPersen: 150, ambang: 80, ambangTersimpan: 100 })).toBe(true);
    expect(kuotaSah({ ...KUOTA, ambang: 50, ambangTersimpan: 50 })).toBe(true);
  });

  it.each<[string, (k: Record<string, unknown>) => void]>([
    ["kunci tambahan", (k) => (k.teks = "x")],
    ["kunci hilang", (k) => delete k.plafon],
    ["terbaca bukan boolean", (k) => (k.terbaca = 1)],
    ["terbaca ≠ (status ≠ tak_terbaca)", (k) => (k.terbaca = false)],
    ["status tak dikenal", (k) => (k.status = "habis")],
    ["jedaManual bukan boolean", (k) => (k.jedaManual = "ya")],
    ["persen dua desimal", (k) => (k.utilisasiPersen = 71.25)],
    ["persen > 150", (k) => (k.utilisasiPersen = 150.1)],
    ["persen negatif", (k) => (k.utilisasiPersen = -0.1)],
    ["persen string", (k) => (k.utilisasiPersen = "71.3")],
    ["persen NaN", (k) => (k.utilisasiPersen = Number.NaN)],
    ["resetsAt tanpa milidetik", (k) => (k.resetsAt = "2026-12-14T09:00:00Z")],
    ["resetsAt bukan UTC", (k) => (k.resetsAt = "2026-12-14T09:00:00.000+07:00")],
    ["umurBacaanMs negatif", (k) => (k.umurBacaanMs = -1)],
    ["umurBacaanMs pecahan", (k) => (k.umurBacaanMs = 1.5)],
    ["bacaan setengah (resetsAt null saja)", (k) => (k.resetsAt = null)],
    ["ambang 0", (k) => ((k.ambang = 0), (k.ambangTersimpan = 0))],
    ["ambang 101", (k) => ((k.ambang = 101), (k.ambangTersimpan = 101), (k.plafon = 101))],
    ["ambang pecahan", (k) => (k.ambang = 60.5)],
    ["ambang ≠ min(tersimpan, plafon)", (k) => (k.ambang = 70)],
    ["ambang di atas plafon", (k) => ((k.ambangTersimpan = 90), (k.ambang = 90))],
    ["plafon bukan bulat", (k) => (k.plafon = "80")],
    ["probeMaks > 1000", (k) => ((k.probeMaksHarian = 1001), (k.probeSisaHariIni = 1))],
    ["probeSisa > probeMaks", (k) => (k.probeSisaHariIni = 25)],
    ["probeSisa negatif", (k) => (k.probeSisaHariIni = -1)],
  ])("menolak: %s", (_, ubah) => {
    const k = salin(KUOTA) as unknown as Record<string, unknown>;
    ubah(k);
    expect(kuotaSah(k)).toBe(false);
  });

  it("terbaca true tanpa bacaan ditolak; non-objek/array/prototipe aneh ditolak; tak pernah melempar", () => {
    expect(kuotaSah({ ...KUOTA, utilisasiPersen: null, resetsAt: null, umurBacaanMs: null })).toBe(false);
    for (const x of [null, undefined, 1, "x", [], [KUOTA], Object.create(KUOTA)]) expect(kuotaSah(x)).toBe(false);
    const jahat = new Proxy({}, { ownKeys: () => { throw new Error("x"); } });
    expect(kuotaSah(jahat)).toBe(false);
  });

  it("ambangSah: bilangan bulat 1..100 saja", () => {
    for (const n of [1, 60, 100]) expect(ambangSah(n)).toBe(true);
    for (const n of [0, 101, -1, 60.5, "60", null, true, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(ambangSah(n)).toBe(false);
  });
});

describe("kontrak v4: versi, op, baris permintaan", () => {
  it("v4 didukung; v1-v3 tetap; op kuota 'kuota' dan 'atur_ambang'", () => {
    expect(VERSI_DIDUKUNG).toEqual([1, 2, 3, 4]);
    expect(VERSI_KUOTA).toBe(4);
    expect(OP_KUOTA).toEqual(["kuota", "atur_ambang"]);
    expect(KODE_DAEMON).toContain("AMBANG_DI_ATAS_PLAFON");
  });

  it("hasilSah: op v4 hanya sah pada v4; pada v1-v3 ditolak walau bentuknya sah", () => {
    for (const op of OP_KUOTA) {
      expect(hasilSah(op, KUOTA, 4)).toBe(true);
      for (const v of [1, 2, 3] as const) expect(hasilSah(op, KUOTA, v)).toBe(false);
      expect(hasilSah(op, { ...KUOTA, x: 1 }, 4)).toBe(false);
    }
  });

  it("v1-v3 tak berubah: status/tugas/arahan memakai aturan lama", () => {
    expect(hasilSah("arahan", { permintaan: "P-1", status: "baru" }, 3)).toBe(true);
    expect(hasilSah("arahan", { permintaan: "P-1", status: "baru" }, 2)).toBe(false);
    expect(hasilSah("tugas", { tugas: [] }, 1)).toBe(true);
    expect(hasilSah("status", KUOTA, 2)).toBe(false);
  });

  it("barisKuota: bentuk persis v4; arg tak sah dilempar tanpa baris", () => {
    expect(JSON.parse(barisKuota("r-1", "kuota"))).toEqual({ v: 4, id: "r-1", op: "kuota" });
    expect(JSON.parse(barisKuota("r-2", "atur_ambang", 70))).toEqual({ v: 4, id: "r-2", op: "atur_ambang", arg: { ambang: 70 } });
    expect(barisKuota("r-1", "kuota").endsWith("\n")).toBe(true);
    expect(() => barisKuota("r-1", "kuota", 5)).toThrow();
    for (const a of [undefined, 0, 101, 60.5, Number.NaN, "60" as unknown as number, null as unknown as number]) expect(() => barisKuota("r-1", "atur_ambang", a)).toThrow();
    expect(() => barisKuota("id salah!", "kuota")).toThrow();
    expect(() => barisKuota("r-1", "jeda" as never)).toThrow();
  });

  it("barisPermintaan (op lama) menolak op v4 di semua versi; tidak pernah mengirim op v4 pada v1-v3", () => {
    for (const v of [1, 2, 3, 4] as const) for (const op of OP_KUOTA) expect(() => barisPermintaan("r-1", op, undefined, v)).toThrow();
  });

  it("uraiAmplop v4: sukses wajib v4 + hasil sah; amplop galat boleh v1; AMBANG_DI_ATAS_PLAFON dikenal", () => {
    const sukses = JSON.stringify({ v: 4, id: "r-1", ok: true, hasil: KUOTA });
    expect(uraiAmplop(sukses, "r-1", "kuota", 4)).toEqual({ ok: true, hasil: KUOTA });
    expect(uraiAmplop(sukses, "r-1", "kuota", 3)).toBeNull();
    expect(uraiAmplop(JSON.stringify({ v: 3, id: "r-1", ok: true, hasil: KUOTA }), "r-1", "kuota", 4)).toBeNull();
    expect(uraiAmplop(JSON.stringify({ v: 4, id: "r-1", ok: true, hasil: { ...KUOTA, x: 1 } }), "r-1", "atur_ambang", 4)).toBeNull();
    expect(uraiAmplop(JSON.stringify({ v: 1, id: "r-1", ok: false, galat: "VERSI_TIDAK_DIDUKUNG" }), "r-1", "kuota", 4)).toEqual({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect(uraiAmplop(JSON.stringify({ v: 4, id: "r-1", ok: false, galat: "AMBANG_DI_ATAS_PLAFON" }), "r-1", "atur_ambang", 4)).toEqual({ ok: false, galat: "AMBANG_DI_ATAS_PLAFON" });
  });
});

describe("klien v4 (daemon palsu)", () => {
  it("bacaKuota: satu baris v4 persis; jawaban sah → ok versi 4", async () => {
    const d = await daemon(ok(KUOTA));
    const r = await bacaKuota({ path: d.path });
    expect(r).toEqual({ ok: true, hasil: KUOTA, versi: 4 });
    expect(d.diterima).toHaveLength(1);
    const { id, ...sisa } = urai(d.diterima[0]);
    expect(id).toMatch(/^hc-[0-9a-f]{18}$/);
    expect(sisa).toEqual({ v: 4, op: "kuota" });
  });

  it("aturAmbang: baris dengan arg.ambang; arg tak sah → PROTOKOL_TIDAK_VALID tanpa mengirim", async () => {
    const d = await daemon(ok(KUOTA));
    expect((await aturAmbang(70, { path: d.path })).ok).toBe(true);
    expect(urai(d.diterima[0])).toMatchObject({ v: 4, op: "atur_ambang", arg: { ambang: 70 } });
    for (const a of [0, 101, 60.5, Number.NaN]) expect(await aturAmbang(a, { path: d.path })).toEqual({ ok: false, galat: "PROTOKOL_TIDAK_VALID" });
    expect(d.diterima).toHaveLength(1);
  });

  it("fallback versi: daemon lama menjawab VERSI_TIDAK_DIDUKUNG → tepat satu permintaan, TIDAK diulang pada versi lain", async () => {
    const d = await daemon(daemonV3);
    expect(await bacaKuota({ path: d.path })).toEqual({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect(await aturAmbang(70, { path: d.path })).toEqual({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect(d.diterima.map((b) => urai(b).v)).toEqual([4, 4]);
  });

  it("op lama pada daemon lama tetap jatuh ke v1 seperti sebelumnya (v1-v3 tak berubah)", async () => {
    const d = await daemon((b) => (urai(b).v === 1 ? ok({ x: 1 })(b) : galat("VERSI_TIDAK_DIDUKUNG", 1)(b)));
    await panggil("status", undefined, { path: d.path });
    expect(d.diterima.map((b) => urai(b).v)).toEqual([2, 1]);
  });

  it("jawaban v4 yang tak lolos kontrak → JAWABAN_TIDAK_VALID", async () => {
    const d = await daemon(ok({ ...KUOTA, persen: 1 }));
    expect(await bacaKuota({ path: d.path })).toEqual({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
  });
});

const H = "pwa.contoh.id";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://${H}/api/seneschal/kuota`, {
    method: "POST",
    headers: { host: H, origin: `https://${H}`, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (sfs: string | null = null) =>
  new Request(`https://${H}/api/seneschal/kuota`, { headers: sfs === null ? {} : { "sec-fetch-site": sfs } });

describe("route /api/seneschal/kuota — GET (baca)", () => {
  it("200 {ok, kuota}, no-store; baris v4 ke daemon", async () => {
    const d = await daemon(ok(KUOTA));
    const r = await handleKuota(get(), { klien: { path: d.path } });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: true, kuota: KUOTA });
    expect(urai(d.diterima[0])).toMatchObject({ v: 4, op: "kuota" });
  });

  it.each(["cross-site", "same-site"])("Sec-Fetch-Site %s → 403, daemon tidak dipanggil", async (sfs) => {
    const d = await daemon(ok(KUOTA));
    const r = await handleKuota(get(sfs), { klien: { path: d.path } });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ ok: false, galat: "LINTAS_SITUS", pesan: "Permintaan lintas situs ditolak." });
    expect(d.diterima).toEqual([]);
  });

  it("daemon lama → 501 VERSI_TIDAK_DIDUKUNG (pesan tetap); daemon mati → 503", async () => {
    const d = await daemon(daemonV3);
    const r = await handleKuota(get(), { klien: { path: d.path } });
    expect(r.status).toBe(501);
    expect(await r.json()).toMatchObject({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect((await handleKuota(get(), { klien: { path: path.join(os.tmpdir(), "tak-ada-kuota.sock") } })).status).toBe(503);
  });
});

describe("route /api/seneschal/kuota — POST (atur_ambang; perlindungan sama dengan kendali)", () => {
  it.each([
    ["tanpa Origin", { origin: "" }],
    ["Origin lain", { origin: "https://jahat.contoh.id" }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }],
    ["tanpa Sec-Fetch-Site", { "sec-fetch-site": "" }],
  ])("%s → 403, daemon tidak dipanggil", async (_, h) => {
    const d = await daemon(ok(KUOTA));
    const headers = Object.fromEntries(Object.entries(h).filter(([, v]) => v !== "")) as Record<string, string>;
    const req = post({ ambang: 70 }, headers);
    for (const [k, v] of Object.entries(h)) if (v === "") req.headers.delete(k);
    const r = await handleAturAmbang(req, { klien: { path: d.path } });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ galat: "LINTAS_SITUS" });
    expect(d.diterima).toEqual([]);
  });

  it.each([
    ["ambang 0", { ambang: 0 }],
    ["ambang 101", { ambang: 101 }],
    ["ambang negatif", { ambang: -5 }],
    ["ambang pecahan", { ambang: 60.5 }],
    ["ambang string", { ambang: "60" }],
    ["ambang null", { ambang: null }],
    ["ambang boolean", { ambang: true }],
    ["ambang hilang", {}],
    ["kunci tambahan", { ambang: 60, plafon: 100 }],
    ["__proto__", '{"ambang":60,"__proto__":{"x":1}}'],
    ["array", [60]],
    ["bukan JSON", "60"],
    ["body > 1 KiB", { ambang: 60, pad: "x".repeat(2000) }],
  ])("input %s → 400, daemon tidak dipanggil", async (_, body) => {
    const d = await daemon(ok(KUOTA));
    const r = await handleAturAmbang(post(body), { klien: { path: d.path } });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ galat: "INPUT_TIDAK_VALID" });
    expect(d.diterima).toEqual([]);
  });

  it("content-type bukan JSON → 400; content-length berlebih → 400 tanpa socket", async () => {
    const d = await daemon(ok(KUOTA));
    expect((await handleAturAmbang(post({ ambang: 70 }, { "content-type": "text/plain" }), { klien: { path: d.path } })).status).toBe(400);
    expect((await handleAturAmbang(post({ ambang: 70 }, { "content-length": "999999" }), { klien: { path: d.path } })).status).toBe(400);
    expect(d.diterima).toEqual([]);
  });

  it("valid → baris v4 atur_ambang dibangun ulang, jawaban kuota SESUDAH perubahan", async () => {
    const baru = { ...KUOTA, ambang: 70, ambangTersimpan: 70 };
    const d = await daemon(ok(baru));
    const r = await handleAturAmbang(post({ ambang: 70 }), { klien: { path: d.path } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, kuota: baru });
    expect(d.diterima).toHaveLength(1);
    const { id, ...sisa } = urai(d.diterima[0]);
    expect(id).toMatch(/^hc-[0-9a-f]{18}$/);
    expect(sisa).toEqual({ v: 4, op: "atur_ambang", arg: { ambang: 70 } });
  });

  it("AMBANG_DI_ATAS_PLAFON → 409 pasti, tanpa baca ulang; LAJU_TERLAMPAUI → 429", async () => {
    const d = await daemon(galat("AMBANG_DI_ATAS_PLAFON"));
    const r = await handleAturAmbang(post({ ambang: 90 }), { klien: { path: d.path } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ galat: "AMBANG_DI_ATAS_PLAFON", pasti: true, pesan: expect.stringContaining("plafon") });
    expect(d.diterima).toHaveLength(1);
    const d2 = await daemon(galat("LAJU_TERLAMPAUI"));
    expect((await handleAturAmbang(post({ ambang: 70 }), { klien: { path: d2.path } })).status).toBe(429);
  });

  it("hasil tidak pasti (BATAS_WAKTU) → kuota dibaca lagi, tidak diulang", async () => {
    const d = await daemon((b) => (urai(b).op === "kuota" ? ok(KUOTA)(b) : galat("BATAS_WAKTU")(b)));
    const r = await handleAturAmbang(post({ ambang: 70 }), { klien: { path: d.path } });
    expect(r.status).toBe(504);
    expect(await r.json()).toMatchObject({ galat: "BATAS_WAKTU", pasti: false, kuota: KUOTA });
    expect(d.diterima.map((b) => urai(b).op)).toEqual(["atur_ambang", "kuota"]);
  });

  it("daemon lama → 501 VERSI_TIDAK_DIDUKUNG, tepat satu panggilan", async () => {
    const d = await daemon(daemonV3);
    const r = await handleAturAmbang(post({ ambang: 70 }), { klien: { path: d.path } });
    expect(r.status).toBe(501);
    expect(d.diterima).toHaveLength(1);
  });

  it("uraiAmbang menerima persis {ambang: 1..100}", () => {
    expect(uraiAmbang({ ambang: 1 })).toEqual({ ambang: 1 });
    expect(uraiAmbang({ ambang: 100 })).toEqual({ ambang: 100 });
    for (const x of [null, [], "x", 5, { ambang: 0 }, { ambang: 101 }, { ambang: 5, x: 1 }, {}]) expect(uraiAmbang(x)).toBeNull();
  });

  it("route.ts: GET/POST terpasang (daemon tak ada → 503; POST lintas situs → 403); metode lain tak diekspor", async () => {
    const env = process.env.SENESCHAL_PWA_SOCKET;
    process.env.SENESCHAL_PWA_SOCKET = path.join(os.tmpdir(), "tak-ada-sn-kuota-route.sock");
    try {
      expect((await GET(get())).status).toBe(503);
      expect((await POST(post({ ambang: 70 }, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
      expect((await POST(post({ ambang: 70 }))).status).toBe(503);
      const mod = (await import("@/app/api/seneschal/kuota/route")) as Record<string, unknown>;
      for (const m of ["PUT", "PATCH", "DELETE"]) expect(mod[m]).toBeUndefined();
    } finally {
      if (env === undefined) delete process.env.SENESCHAL_PWA_SOCKET;
      else process.env.SENESCHAL_PWA_SOCKET = env;
    }
  });
});

describe("route /api/seneschal/kuota — batas body 1 KiB (route.ts sebenarnya)", () => {
  /** JSON sah `{"ambang":70}` + spasi hingga tepat `byte` byte: hanya ukuran yang berbeda antar kasus. */
  const bodyUkuran = (byte: number) => `{"ambang":70}`.padEnd(byte, " ");
  async function denganSocketHilang<T>(f: () => Promise<T>): Promise<T> {
    const env = process.env.SENESCHAL_PWA_SOCKET;
    process.env.SENESCHAL_PWA_SOCKET = path.join(os.tmpdir(), "tak-ada-sn-kuota-batas.sock");
    try {
      return await f();
    } finally {
      if (env === undefined) delete process.env.SENESCHAL_PWA_SOCKET;
      else process.env.SENESCHAL_PWA_SOCKET = env;
    }
  }

  it("tepat 1024 byte lolos pembatas (sampai ke daemon: 503), 1025 byte ditolak 400 INPUT_TIDAK_VALID", async () => {
    await denganSocketHilang(async () => {
      expect(bodyUkuran(1024)).toHaveLength(1024);
      expect((await POST(post(bodyUkuran(1024)))).status).toBe(503);
      const r = await POST(post(bodyUkuran(1025)));
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ ok: false, galat: "INPUT_TIDAK_VALID" });
    });
  });

  it("body besar tanpa Content-Length (aliran) ditolak 400; Content-Length > 1024 ditolak walau isi kecil", async () => {
    await denganSocketHilang(async () => {
      const aliran = new Request(`https://${H}/api/seneschal/kuota`, {
        method: "POST",
        headers: { host: H, origin: `https://${H}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
        body: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(bodyUkuran(600)));
            c.enqueue(new TextEncoder().encode(" ".repeat(600)));
            c.close();
          },
        }),
        // @ts-expect-error opsi khusus undici untuk body aliran
        duplex: "half",
      });
      expect(aliran.headers.get("content-length")).toBeNull();
      expect((await POST(aliran)).status).toBe(400);
      expect((await POST(post({ ambang: 70 }, { "content-length": "1025" }))).status).toBe(400);
    });
  });

  it("batas dihitung dalam byte, bukan karakter: 600 karakter 2-byte (1200 byte) ditolak", async () => {
    await denganSocketHilang(async () => {
      // Sah selain ukuran: kunci ganda, JSON.parse memakai yang terakhir → {ambang: 70}.
      const body = `{"ambang":"${"é".repeat(600)}","ambang":70}`;
      expect(JSON.parse(body)).toEqual({ ambang: 70 });
      expect(body.length).toBeLessThan(1024);
      expect(new TextEncoder().encode(body).length).toBeGreaterThan(1024);
      expect((await POST(post(body))).status).toBe(400);
    });
  });

  it("body besar ditolak sebelum socket: daemon palsu tidak menerima apa pun", async () => {
    const d = await daemon(ok(KUOTA));
    const r = await handleAturAmbang(post(bodyUkuran(1025)), { klien: { path: d.path } });
    expect(r.status).toBe(400);
    expect(d.diterima).toEqual([]);
  });
});
