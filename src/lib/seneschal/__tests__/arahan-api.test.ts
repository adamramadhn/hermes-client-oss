import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handleArahan, handleArahanDaftar, MAKS_BODY_ARAHAN, uraiArahan } from "@/lib/seneschal/handler";
import { bacaArahan, kirimArahan, panggil } from "@/lib/seneschal/klien";
import {
  barisArahan,
  daftarArahanSah,
  hasilSah,
  MAKS_BYTE_ARAHAN,
  teksArahan,
  uraiAmplop,
  ukuranArahan,
  type ArahanPwa,
} from "@/lib/seneschal/kontrak";
import { GET, POST } from "@/app/api/seneschal/arahan/route";

/** Daemon palsu di unix socket (pola klien.test.ts). */
const dirs: string[] = [];
const servers: net.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function daemon(jawab: (baris: string) => string | null): Promise<{ path: string; diterima: string[] }> {
  const d = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "sn-ar-"));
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
const urai = (b: string) => JSON.parse(b) as { v: number; id: string; op: string; arg?: { teks: string; kunci: string } };
const ok = (hasil: unknown) => (b: string) => `${JSON.stringify({ v: urai(b).v, id: urai(b).id, ok: true, hasil })}\n`;
const galat = (kode: string, v?: number) => (b: string) => `${JSON.stringify({ v: v ?? urai(b).v, id: urai(b).id, ok: false, galat: kode })}\n`;

const KUNCI = "kunci_Arahan-0001";
const WAKTU = "2026-12-10T01:02:03.004Z";
const A = (o: Partial<ArahanPwa> = {}): ArahanPwa => ({ id: "P-3", status: "baru", kode: null, dibuat: WAKTU, task: null, ...o });
/** Daemon v3: arahan → P-1, arahan_daftar → [P-1]. */
const daemonV3 = (b: string) =>
  urai(b).op === "arahan" ? ok({ permintaan: "P-1", status: "baru" })(b) : ok({ arahan: [A({ id: "P-1" })] })(b);
/** Daemon v2 (lama): v3 → VERSI_TIDAK_DIDUKUNG beramplop v1, op tidak dijalankan. */
const daemonV2 = (b: string) => (urai(b).v === 3 ? galat("VERSI_TIDAK_DIDUKUNG", 1)(b) : ok({})(b));

describe("kontrak v3 arahan (salinan aturan daemon)", () => {
  it("teksArahan: NFC, kontrol, surrogate, batas 3000 byte terkode JSON — sama dengan daemon", () => {
    expect(teksArahan("é")).toBe("é");
    expect(teksArahan("a\n\tb")).toBe("a\n\tb");
    for (const x of ["", " \n\t", "a\rb", "a\u0000", "a\u001b", "a\u007f", "a\u0085", "a\ud800", 1, null])
      expect(teksArahan(x)).toBeNull();
    expect(MAKS_BYTE_ARAHAN).toBe(3000);
    expect([teksArahan("a".repeat(3000)) !== null, teksArahan("a".repeat(3001))]).toEqual([true, null]);
    expect([teksArahan("😀".repeat(750)) !== null, teksArahan(`${"😀".repeat(750)}a`)]).toEqual([true, null]);
    expect(teksArahan("é".repeat(1200))).not.toBeNull(); // 3600 mentah → 2400 sesudah NFC
    for (const c of ["\n", "\t", '"', "\\"]) {
      expect(teksArahan(`x${c.repeat(1499)}`)).not.toBeNull();
      expect(teksArahan(`x${c.repeat(1500)}`)).toBeNull();
    }
    expect(ukuranArahan("👩‍💻")).toBe(11);
    expect(ukuranArahan("  ")).toBe(6);
    const bidi = "مرحبا ‏ ‮abc‬ ⁧x⁩";
    expect(teksArahan(bidi)).toBe(bidi);
  });

  it("hasilSah/daftarArahanSah: bentuk persis, hanya v3, ≤ 50, id unik, task ⇒ diterapkan, tanpa teks", () => {
    expect(hasilSah("arahan", { permintaan: "P-1", status: "baru" }, 3)).toBe(true);
    expect(hasilSah("arahan", { permintaan: "P-1", status: "baru" }, 2)).toBe(false);
    expect(hasilSah("arahan", { permintaan: "P-1", status: "baru", teks: "x" }, 3)).toBe(false);
    expect(hasilSah("arahan", { permintaan: "T-1", status: "baru" }, 3)).toBe(false);
    expect(hasilSah("arahan_daftar", { arahan: [A({ status: "diterapkan", task: "T-4" })] }, 3)).toBe(true);
    expect(daftarArahanSah(Array.from({ length: 50 }, (_, i) => A({ id: `P-${i + 1}` })))).toBe(true);
    expect(daftarArahanSah(Array.from({ length: 51 }, (_, i) => A({ id: `P-${i + 1}` })))).toBe(false);
    for (const e of [A({ task: "T-1" }), A({ kode: "teks bebas" }), A({ id: "P-0" }), { ...A(), teks: "x" }, A({ dibuat: "kemarin" })])
      expect(daftarArahanSah([e])).toBe(false);
    expect(daftarArahanSah([A(), A()])).toBe(false);
    expect(uraiAmplop(JSON.stringify({ v: 3, id: "x", ok: false, galat: "KUNCI_BENTROK" }), "x", "arahan", 3)).toEqual({ ok: false, galat: "KUNCI_BENTROK" });
  });

  it("barisArahan: v3, teks dinormalisasi ulang, input tak sah dilempar", () => {
    expect(barisArahan("hc-1", "arahan", { teks: "é", kunci: KUNCI })).toBe(
      `{"v":3,"id":"hc-1","op":"arahan","arg":{"teks":"é","kunci":"${KUNCI}"}}\n`
    );
    expect(barisArahan("hc-1", "arahan_daftar")).toBe('{"v":3,"id":"hc-1","op":"arahan_daftar"}\n');
    expect(() => barisArahan("hc-1", "arahan", { teks: "a\rb", kunci: KUNCI })).toThrow();
    expect(() => barisArahan("hc-1", "arahan", { teks: "x", kunci: "pendek" })).toThrow();
    expect(() => barisArahan("hc-1", "arahan_daftar", { teks: "x", kunci: KUNCI })).toThrow();
    // Baris terpanjang tetap < 4096 byte (batas daemon).
    const b = barisArahan("h".repeat(64), "arahan", { teks: '"'.repeat(1500), kunci: "k".repeat(64) });
    expect(Buffer.byteLength(b)).toBeLessThanOrEqual(4096);
  });
});

describe("klien socket: op arahan (v3, tanpa versi mundur)", () => {
  it("arahan/arahan_daftar mengirim baris v3 persis; jawaban divalidasi", async () => {
    const d = await daemon(daemonV3);
    expect(await kirimArahan({ teks: "tambah fitur", kunci: KUNCI }, { path: d.path, idMinta: "hc-a" })).toEqual({
      ok: true,
      hasil: { permintaan: "P-1", status: "baru" },
      versi: 3,
    });
    expect(await bacaArahan({ path: d.path, idMinta: "hc-d" })).toEqual({ ok: true, hasil: { arahan: [A({ id: "P-1" })] }, versi: 3 });
    expect(d.diterima).toEqual([
      `{"v":3,"id":"hc-a","op":"arahan","arg":{"teks":"tambah fitur","kunci":"${KUNCI}"}}`,
      '{"v":3,"id":"hc-d","op":"arahan_daftar"}',
    ]);
  });

  it("daemon lama: VERSI_TIDAK_DIDUKUNG diteruskan, TIDAK diulang dengan v2/v1; op lama tetap v2", async () => {
    const d = await daemon(daemonV2);
    expect(await kirimArahan({ teks: "x", kunci: KUNCI }, { path: d.path })).toEqual({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect(await bacaArahan({ path: d.path })).toEqual({ ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
    expect(d.diterima.map((b) => urai(b).v)).toEqual([3, 3]);
    const d2 = await daemon(ok({ jeda: 1 }));
    await panggil("status", undefined, { path: d2.path });
    expect(urai(d2.diterima[0] as string).v).toBe(2);
  });

  it("arg tak sah → PROTOKOL_TIDAK_VALID tanpa mengirim; jawaban berisi teks → JAWABAN_TIDAK_VALID", async () => {
    const d = await daemon(ok({ permintaan: "P-1", status: "baru", teks: "bocor" }));
    expect(await kirimArahan({ teks: "", kunci: KUNCI }, { path: d.path })).toEqual({ ok: false, galat: "PROTOKOL_TIDAK_VALID" });
    expect(d.diterima).toEqual([]);
    expect(await kirimArahan({ teks: "x", kunci: KUNCI }, { path: d.path })).toEqual({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
  });
});

const H = "pwa.contoh.id";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://${H}/api/seneschal/arahan`, {
    method: "POST",
    headers: { host: H, origin: `https://${H}`, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (headers: Record<string, string> = {}) => new Request(`https://${H}/api/seneschal/arahan`, { headers: { host: H, ...headers } });

describe("handler /api/seneschal/arahan", () => {
  it("POST sah → 200 {arahan}; baris ke daemon dibangun ulang (NFC, CR tak lolos), tanpa repo/project", async () => {
    const d = await daemon(daemonV3);
    const log: string[] = [];
    const r = await handleArahan(post({ teks: "Tambah é rahasia", kunci: KUNCI }), { klien: { path: d.path }, log: (m) => log.push(m) });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: true, arahan: { permintaan: "P-1", status: "baru" } });
    const m = urai(d.diterima[0] as string);
    expect(m).toEqual({ v: 3, id: expect.stringMatching(/^hc-[0-9a-f]{18}$/), op: "arahan", arg: { teks: "Tambah é rahasia", kunci: KUNCI } });
    expect(log.join("\n")).not.toContain("rahasia");
  });

  it.each([
    ["tanpa Origin", { origin: "" }],
    ["Origin lain", { origin: "https://jahat.contoh.id" }],
    ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }],
    ["tanpa Sec-Fetch-Site", { "sec-fetch-site": "" }],
  ])("POST %s → 403, daemon tidak dipanggil", async (_, h) => {
    const d = await daemon(daemonV3);
    const req = post({ teks: "x", kunci: KUNCI }, Object.fromEntries(Object.entries(h).filter(([, v]) => v !== "")) as Record<string, string>);
    for (const [k, v] of Object.entries(h)) if (v === "") req.headers.delete(k);
    expect((await handleArahan(req, { klien: { path: d.path } })).status).toBe(403);
    expect(d.diterima).toEqual([]);
  });

  it.each([
    ["teks kosong", { teks: " ", kunci: KUNCI }],
    ["teks CR", { teks: "a\r\nb", kunci: KUNCI }],
    ["teks 3001 byte", { teks: "a".repeat(3001), kunci: KUNCI }],
    ["kunci pendek", { teks: "x", kunci: "pendek" }],
    ["repo dari klien", { teks: "x", kunci: KUNCI, repo: "o/r" }],
    ["project dari klien", { teks: "x", kunci: KUNCI, project: "PRJ-1" }],
    ["tanpa kunci", { teks: "x" }],
    ["__proto__", `{"teks":"x","kunci":"${KUNCI}","__proto__":{}}`],
    ["bukan JSON", "x"],
    ["array", [1]],
    ["body > 8 KiB", { teks: "x", kunci: KUNCI, pad: "x".repeat(MAKS_BODY_ARAHAN) }],
  ])("POST %s → 400, daemon tidak dipanggil", async (_, body) => {
    const d = await daemon(daemonV3);
    expect((await handleArahan(post(body), { klien: { path: d.path } })).status).toBe(400);
    expect(d.diterima).toEqual([]);
  });

  it("content-type bukan JSON → 400; content-length palsu besar → 400", async () => {
    const d = await daemon(daemonV3);
    expect((await handleArahan(post({ teks: "x", kunci: KUNCI }, { "content-type": "text/plain" }), { klien: { path: d.path } })).status).toBe(400);
    expect((await handleArahan(post({ teks: "x", kunci: KUNCI }, { "content-length": "999999" }), { klien: { path: d.path } })).status).toBe(400);
    expect(d.diterima).toEqual([]);
  });

  it("hasil tidak pasti (BATAS_WAKTU) → daftar dibaca lagi, tidak diulang; daftar gagal → arahan null", async () => {
    const d = await daemon((b) => (urai(b).op === "arahan" ? galat("BATAS_WAKTU")(b) : ok({ arahan: [A({ id: "P-1" })] })(b)));
    const r = await handleArahan(post({ teks: "x", kunci: KUNCI }), { klien: { path: d.path } });
    expect(r.status).toBe(504);
    expect(await r.json()).toMatchObject({ ok: false, galat: "BATAS_WAKTU", pasti: false, arahan: [A({ id: "P-1" })] });
    expect(d.diterima.map((b) => urai(b).op)).toEqual(["arahan", "arahan_daftar"]);
    const g = await daemon(galat("GAGAL_INTERNAL"));
    expect(await (await handleArahan(post({ teks: "x", kunci: KUNCI }), { klien: { path: g.path } })).json()).toMatchObject({
      galat: "GAGAL_INTERNAL",
      pasti: false,
      arahan: null,
    });
  });

  it("KUNCI_BENTROK → 409 pasti; LAJU_TERLAMPAUI/ANTREAN_ARAHAN_PENUH → 429 pasti; daemon lama → 501 VERSI_TIDAK_DIDUKUNG (tanpa baca ulang)", async () => {
    for (const [kode, http] of [
      ["KUNCI_BENTROK", 409],
      ["LAJU_TERLAMPAUI", 429],
      ["ANTREAN_ARAHAN_PENUH", 429],
    ] as const) {
      const d = await daemon(galat(kode));
      const r = await handleArahan(post({ teks: "x", kunci: KUNCI }), { klien: { path: d.path } });
      expect(r.status).toBe(http);
      expect(await r.json()).toMatchObject({ ok: false, galat: kode, pasti: true, pesan: expect.any(String) });
      expect(d.diterima).toHaveLength(1);
    }
    const lama = await daemon(daemonV2);
    const r = await handleArahan(post({ teks: "x", kunci: KUNCI }), { klien: { path: lama.path } });
    expect(r.status).toBe(501);
    expect(await r.json()).toMatchObject({ galat: "VERSI_TIDAK_DIDUKUNG", pasti: true });
    expect(lama.diterima).toHaveLength(1);
  });

  it("GET daftar → 200; lintas situs → 403; daemon lama → 501; mati → 503", async () => {
    const d = await daemon(daemonV3);
    const r = await handleArahanDaftar(get({ "sec-fetch-site": "same-origin" }), { klien: { path: d.path } });
    expect(await r.json()).toEqual({ ok: true, arahan: [A({ id: "P-1" })] });
    expect((await handleArahanDaftar(get({ "sec-fetch-site": "cross-site" }), { klien: { path: d.path } })).status).toBe(403);
    expect(d.diterima).toHaveLength(1);
    const lama = await daemon(daemonV2);
    expect((await handleArahanDaftar(get(), { klien: { path: lama.path } })).status).toBe(501);
    const mati = await handleArahanDaftar(get(), { klien: { path: path.join(os.tmpdir(), "tak-ada-sn.sock") } });
    expect(mati.status).toBe(503);
  });

  it("route: GET/POST terpasang (daemon tak ada di sandbox → 503, POST lintas situs → 403)", async () => {
    const env = process.env.SENESCHAL_PWA_SOCKET;
    process.env.SENESCHAL_PWA_SOCKET = path.join(os.tmpdir(), "tak-ada-sn-route.sock");
    try {
      expect((await GET(get())).status).toBe(503);
      expect((await POST(post({ teks: "x", kunci: KUNCI }, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    } finally {
      if (env === undefined) delete process.env.SENESCHAL_PWA_SOCKET;
      else process.env.SENESCHAL_PWA_SOCKET = env;
    }
  });

  it("ANTREAN_ARAHAN_PENUH: pesan Indonesia tetap, pasti (tanpa baca ulang daftar), amplop dikenali kontrak", async () => {
    const d = await daemon(galat("ANTREAN_ARAHAN_PENUH"));
    const r = await handleArahan(post({ teks: "x", kunci: KUNCI }), { klien: { path: d.path } });
    expect(await r.json()).toEqual({
      ok: false,
      galat: "ANTREAN_ARAHAN_PENUH",
      pesan: "Terlalu banyak arahan menunggu perencana; tunggu sampai diproses.",
      pasti: true,
    });
    expect(d.diterima.map((b) => urai(b).op)).toEqual(["arahan"]);
    expect(uraiAmplop(JSON.stringify({ v: 3, id: "x", ok: false, galat: "ANTREAN_ARAHAN_PENUH" }), "x", "arahan", 3)).toEqual({
      ok: false,
      galat: "ANTREAN_ARAHAN_PENUH",
    });
  });

  it("uraiArahan menerima persis {teks, kunci}", () => {
    expect(uraiArahan({ teks: "é", kunci: KUNCI })).toEqual({ teks: "é", kunci: KUNCI });
    expect(uraiArahan({ kunci: KUNCI, teks: "x" })).toEqual({ teks: "x", kunci: KUNCI });
    for (const x of [null, [], "x", {}, { teks: "x", kunci: KUNCI, lain: 1 }, Object.create({ teks: "x", kunci: KUNCI })]) expect(uraiArahan(x)).toBeNull();
  });
});
