import { originAllowed } from "@/lib/ledger/handler";
import { aturAmbang, bacaArahan, bacaKuota, bacaStatus, bacaTugas, kirimArahan, panggil, type Galat, type OpsiKlien } from "@/lib/seneschal/klien";
import {
  ambangSah,
  KODE_TIDAK_PASTI,
  OP_KENDALI,
  RE_KUNCI_ARAHAN,
  TARGET_HENTI,
  teksArahan,
  type OpKendali,
  type TargetHenti,
} from "@/lib/seneschal/kontrak";

/**
 * KHUSUS SERVER. Inti route `/api/seneschal/*` (diuji tanpa Next). Di belakang middleware MG
 * (JWT Cloudflare Access + allowlist pemilik). Peta HTTP → op TETAP (seneschal fase-3 §10.3 A4):
 * - GET  /api/seneschal/status  → `status`   (Sec-Fetch-Site hanya tidak ada / same-origin / none)
 * - GET  /api/seneschal/tugas   → `tugas`    (idem)
 * - POST /api/seneschal/kendali → `jeda` | `lanjut` | `reset_harian` | `henti_paksa` (slot)
 * - GET  /api/seneschal/arahan  → `arahan_daftar` (v3)
 * - POST /api/seneschal/arahan  → `arahan` (v3) `{teks, kunci}`: same-origin wajib seperti kendali, ≤ 8 KiB
 * - GET  /api/seneschal/kuota   → `kuota` (v4); daemon lama → 501 `VERSI_TIDAK_DIDUKUNG` (UI menandai "belum didukung")
 * - POST /api/seneschal/kuota   → `atur_ambang` (v4) `{ambang: 1..100}`: kendali (same-origin wajib, ≤ 1 KiB)
 * JSON dari browser tidak pernah diteruskan: body POST diurai ke enum tervalidasi lalu baris
 * permintaan dibangun ulang (kontrak.ts `barisPermintaan`). POST wajib same-origin (R6: `Origin` =
 * host aplikasi DAN `Sec-Fetch-Site: same-origin`), JSON, ≤ 1 KiB; henti paksa wajib `konfirmasi`.
 */

export const MAKS_BODY_KENDALI = 1024;
/** Teks arahan ≤ 3000 byte terkode JSON + kunci + kunci JSON; 8 KiB memberi ruang untuk escape `\uXXXX`. */
export const MAKS_BODY_ARAHAN = 8 * 1024;

/** Pesan tetap untuk pengguna (tidak ada teks dari daemon). */
export const PESAN_GALAT: Record<Galat | "INPUT_TIDAK_VALID" | "LINTAS_SITUS", string> = {
  KONFIGURASI: "Konfigurasi socket Seneschal di server tidak valid.",
  TIDAK_AKTIF: "Seneschal belum aktif (daemon tidak berjalan atau socket belum ada).",
  AKSES_SOCKET: "PWA tidak diizinkan membuka socket Seneschal (izin/grup socket).",
  PEER_DITOLAK: "Daemon menolak PWA ini (uid service PWA tidak dikenal daemon).",
  BATAS_WAKTU_KLIEN: "Daemon tidak menjawab tepat waktu.",
  PUTUS: "Koneksi ke daemon terputus tanpa jawaban.",
  JAWABAN_TIDAK_VALID: "Jawaban daemon tidak sesuai kontrak (versi daemon dan PWA tidak cocok?).",
  PESAN_TERLALU_BESAR: "Permintaan ditolak daemon (terlalu besar).",
  PROTOKOL_TIDAK_VALID: "Permintaan ditolak daemon (protokol).",
  VERSI_TIDAK_DIDUKUNG: "Versi kontrak tidak didukung daemon (daemon belum diperbarui).",
  OP_TIDAK_DIKENAL: "Operasi tidak dikenal daemon.",
  ARG_TIDAK_VALID: "Argumen ditolak daemon.",
  LAJU_TERLAMPAUI: "Terlalu banyak permintaan; tunggu sebentar.",
  BATAS_WAKTU: "Daemon belum selesai dalam 10 detik.",
  KENDALI_ANTRE_PENUH: "Antrean kendali daemon penuh; aksi TIDAK dijalankan.",
  GAGAL_INTERNAL: "Daemon gagal menjalankan operasi.",
  KUNCI_BENTROK: "Kunci arahan sudah dipakai untuk teks lain; arahan TIDAK dibuat. Kirim ulang sebagai arahan baru.",
  ANTREAN_ARAHAN_PENUH: "Terlalu banyak arahan menunggu perencana; tunggu sampai diproses.",
  AMBANG_DI_ATAS_PLAFON: "Ambang di atas plafon yang diizinkan daemon; ambang TIDAK diubah.",
  INPUT_TIDAK_VALID: "Permintaan tidak valid.",
  LINTAS_SITUS: "Permintaan lintas situs ditolak.",
};

const STATUS_HTTP: Partial<Record<Galat, number>> = {
  KONFIGURASI: 503,
  TIDAK_AKTIF: 503,
  AKSES_SOCKET: 503,
  PEER_DITOLAK: 503,
  KENDALI_ANTRE_PENUH: 503,
  LAJU_TERLAMPAUI: 429,
  BATAS_WAKTU: 504,
  BATAS_WAKTU_KLIEN: 504,
  KUNCI_BENTROK: 409,
  ANTREAN_ARAHAN_PENUH: 429,
  VERSI_TIDAK_DIDUKUNG: 501,
  AMBANG_DI_ATAS_PLAFON: 409,
};

export interface DepsSeneschal {
  klien?: OpsiKlien;
  log?: (m: string) => void;
}

const NO_STORE = { "cache-control": "no-store" } as const;
const json = (status: number, body: unknown) => Response.json(body, { status, headers: NO_STORE });
const gagal = (g: Galat, extra: Record<string, unknown> = {}) =>
  json(STATUS_HTTP[g] ?? 502, { ok: false, galat: g, pesan: PESAN_GALAT[g], ...extra });

/** Nilai `Sec-Fetch-Site` yang boleh untuk GET baca: tidak ada (klien lama/non-browser), same-origin, none. */
const SITUS_BACA_SAH = new Set([null, "same-origin", "none"]);

/**
 * GET baca menolak permintaan lintas situs (`cross-site`, juga `same-site` dari subdomain lain): halaman
 * asing yang memicu GET dengan kuki CF Access bisa menghabiskan kuota laju GLOBAL daemon (30 burst,
 * 120/menit) sehingga henti paksa pemilik sempat ditolak `LAJU_TERLAMPAUI`.
 */
function tolakLintasSitusBaca(req: Request | undefined, deps: DepsSeneschal): Response | null {
  if (!req) return null;
  if (SITUS_BACA_SAH.has(req.headers.get("sec-fetch-site"))) return null;
  deps.log?.("[seneschal] baca ditolak: lintas situs");
  return json(403, { ok: false, galat: "LINTAS_SITUS", pesan: PESAN_GALAT.LINTAS_SITUS });
}

export async function handleStatus(req?: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakLintasSitusBaca(req, deps);
  if (tolak) return tolak;
  const r = await bacaStatus(deps.klien);
  if (!r.ok) {
    deps.log?.(`[seneschal] status → ${r.galat}`);
    return gagal(r.galat);
  }
  return json(200, { ok: true, status: r.hasil });
}

export async function handleTugas(req?: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakLintasSitusBaca(req, deps);
  if (tolak) return tolak;
  const r = await bacaTugas(deps.klien);
  if (!r.ok) {
    deps.log?.(`[seneschal] tugas → ${r.galat}`);
    return gagal(r.galat);
  }
  // `versi` 1 = daemon lama: entri dinormalkan ke v2 dengan repo/putaran/kode null (UI memberi catatan).
  return json(200, { ok: true, tugas: r.hasil.tugas, versi: r.versi });
}

type Aksi = { op: OpKendali; slot?: TargetHenti };

/** Body POST → aksi tervalidasi, atau null. Hanya kunci `aksi`, `slot`, `konfirmasi`. */
export function uraiAksi(body: unknown): Aksi | null {
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.getPrototypeOf(body) !== Object.prototype) return null;
  const b = body as Record<string, unknown>;
  const kunci = Object.keys(b);
  if (!(OP_KENDALI as readonly unknown[]).includes(b.aksi)) return null;
  const op = b.aksi as OpKendali;
  if (op === "henti_paksa") {
    if (!kunci.every((k) => ["aksi", "slot", "konfirmasi"].includes(k))) return null;
    if (!(TARGET_HENTI as readonly unknown[]).includes(b.slot)) return null;
    // Konfirmasi ganda di UI dikirim eksplisit: tanpa ini server menolak (tak ada henti paksa "kebetulan").
    if (b.konfirmasi !== "henti") return null;
    return { op, slot: b.slot as TargetHenti };
  }
  return kunci.length === 1 ? { op } : null;
}

async function bacaBody(req: Request, maks = MAKS_BODY_KENDALI): Promise<string | null> {
  const cl = req.headers.get("content-length");
  if (cl !== null && (!/^\d{1,7}$/.test(cl) || Number(cl) > maks)) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const bagian: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maks) {
      await reader.cancel().catch(() => {});
      return null;
    }
    bagian.push(value);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(bagian));
  } catch {
    return null;
  }
}

/** R6: kuki CF Access ikut terkirim pada permintaan lintas situs → POST wajib same-origin eksplisit + JSON. */
function tolakPost(req: Request, deps: DepsSeneschal, nama: string): Response | null {
  if (req.headers.get("origin") === null || !originAllowed(req) || req.headers.get("sec-fetch-site") !== "same-origin") {
    deps.log?.(`[seneschal] ${nama} ditolak: lintas situs`);
    return json(403, { ok: false, galat: "LINTAS_SITUS", pesan: PESAN_GALAT.LINTAS_SITUS });
  }
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return json(400, { ok: false, galat: "INPUT_TIDAK_VALID", pesan: PESAN_GALAT.INPUT_TIDAK_VALID });
  }
  return null;
}

const tidakPastiDari = (g: Galat) =>
  (KODE_TIDAK_PASTI as readonly string[]).includes(g) || g === "BATAS_WAKTU_KLIEN" || g === "PUTUS";

export async function handleKendali(req: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakPost(req, deps, "kendali");
  if (tolak) return tolak;
  const teks = await bacaBody(req);
  let aksi: Aksi | null = null;
  try {
    aksi = teks === null ? null : uraiAksi(JSON.parse(teks));
  } catch {
    aksi = null;
  }
  if (!aksi) return json(400, { ok: false, galat: "INPUT_TIDAK_VALID", pesan: PESAN_GALAT.INPUT_TIDAK_VALID });

  deps.log?.(`[seneschal] kendali ${aksi.op}${aksi.slot ? ` ${aksi.slot}` : ""}`);
  const r = await panggil(aksi.op, aksi.slot, deps.klien);
  if (r.ok) return json(200, { ok: true, status: r.hasil });
  deps.log?.(`[seneschal] kendali ${aksi.op} → ${r.galat}`);
  // Hasil tidak pasti: aksi mungkin sudah/masih berjalan. Baca status lagi, JANGAN ulang otomatis.
  if (!tidakPastiDari(r.galat)) return gagal(r.galat, { pasti: true });
  const s = await bacaStatus(deps.klien);
  return gagal(r.galat, { pasti: false, status: s.ok ? s.hasil : null });
}

/** GET /api/seneschal/kuota → `kuota` (v4). Daemon lama → 501 `VERSI_TIDAK_DIDUKUNG` (tanpa mundur versi). */
export async function handleKuota(req?: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakLintasSitusBaca(req, deps);
  if (tolak) return tolak;
  const r = await bacaKuota(deps.klien);
  if (!r.ok) {
    deps.log?.(`[seneschal] kuota → ${r.galat}`);
    return gagal(r.galat);
  }
  return json(200, { ok: true, kuota: r.hasil });
}

/** Body POST atur ambang → `{ambang}` bilangan bulat 1..100 (hanya kunci `ambang`), atau null. Plafon dicek daemon. */
export function uraiAmbang(body: unknown): { ambang: number } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.getPrototypeOf(body) !== Object.prototype) return null;
  const b = body as Record<string, unknown>;
  const kunci = Object.keys(b);
  if (kunci.length !== 1 || kunci[0] !== "ambang" || !ambangSah(b.ambang)) return null;
  return { ambang: b.ambang };
}

/**
 * POST /api/seneschal/kuota → `atur_ambang`. Perlindungan sama dengan kendali (same-origin + JSON + ≤ 1 KiB,
 * validasi sebelum socket). Hasil tidak pasti: kuota dibaca lagi, TIDAK diulang otomatis.
 */
export async function handleAturAmbang(req: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakPost(req, deps, "atur_ambang");
  if (tolak) return tolak;
  const teks = await bacaBody(req);
  let a: { ambang: number } | null = null;
  try {
    a = teks === null ? null : uraiAmbang(JSON.parse(teks));
  } catch {
    a = null;
  }
  if (!a) return json(400, { ok: false, galat: "INPUT_TIDAK_VALID", pesan: PESAN_GALAT.INPUT_TIDAK_VALID });
  deps.log?.(`[seneschal] atur_ambang ${a.ambang}`);
  const r = await aturAmbang(a.ambang, deps.klien);
  if (r.ok) return json(200, { ok: true, kuota: r.hasil });
  deps.log?.(`[seneschal] atur_ambang → ${r.galat}`);
  if (!tidakPastiDari(r.galat)) return gagal(r.galat, { pasti: true });
  const k = await bacaKuota(deps.klien);
  return gagal(r.galat, { pasti: false, kuota: k.ok ? k.hasil : null });
}

/** GET /api/seneschal/arahan → `arahan_daftar` (v3). Daemon lama → 501 `VERSI_TIDAK_DIDUKUNG` (UI menyembunyikan kotak). */
export async function handleArahanDaftar(req?: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakLintasSitusBaca(req, deps);
  if (tolak) return tolak;
  const r = await bacaArahan(deps.klien);
  if (!r.ok) {
    deps.log?.(`[seneschal] arahan_daftar → ${r.galat}`);
    return gagal(r.galat);
  }
  return json(200, { ok: true, arahan: r.hasil.arahan });
}

/**
 * Body POST arahan → `{teks (NFC), kunci}` tervalidasi (aturan daemon persis), atau null. Hanya kunci
 * `teks` dan `kunci`; repo/project TIDAK pernah dari klien (daemon memakai konfigurasinya).
 */
export function uraiArahan(body: unknown): { teks: string; kunci: string } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.getPrototypeOf(body) !== Object.prototype) return null;
  const b = body as Record<string, unknown>;
  const kunci = Object.keys(b);
  if (kunci.length !== 2 || !kunci.includes("teks") || !kunci.includes("kunci")) return null;
  const teks = teksArahan(b.teks);
  if (teks === null || typeof b.kunci !== "string" || !RE_KUNCI_ARAHAN.test(b.kunci)) return null;
  return { teks, kunci: b.kunci };
}

/**
 * POST /api/seneschal/arahan. Hasil tidak pasti (BATAS_WAKTU/GAGAL_INTERNAL/JAWABAN_TIDAK_VALID, klien
 * timeout/putus): daftar dibaca lagi dan dikembalikan `{pasti:false, arahan}`; TIDAK diulang otomatis
 * (pengulangan manual memakai kunci yang sama: idempoten di daemon). Log tanpa teks.
 */
export async function handleArahan(req: Request, deps: DepsSeneschal = {}): Promise<Response> {
  const tolak = tolakPost(req, deps, "arahan");
  if (tolak) return tolak;
  const teks = await bacaBody(req, MAKS_BODY_ARAHAN);
  let a: { teks: string; kunci: string } | null = null;
  try {
    a = teks === null ? null : uraiArahan(JSON.parse(teks));
  } catch {
    a = null;
  }
  if (!a) return json(400, { ok: false, galat: "INPUT_TIDAK_VALID", pesan: PESAN_GALAT.INPUT_TIDAK_VALID });
  deps.log?.("[seneschal] arahan");
  const r = await kirimArahan(a, deps.klien);
  if (r.ok) return json(200, { ok: true, arahan: r.hasil });
  deps.log?.(`[seneschal] arahan → ${r.galat}`);
  if (!tidakPastiDari(r.galat)) return gagal(r.galat, { pasti: true });
  const d = await bacaArahan(deps.klien);
  return gagal(r.galat, { pasti: false, arahan: d.ok ? d.hasil.arahan : null });
}
