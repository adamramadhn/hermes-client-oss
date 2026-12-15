import { AUTH_EXPIRED_EVENT } from "@/lib/gateway/client";
import {
  daftarArahanSah,
  daftarTugasSah,
  hasilArahanSah,
  kuotaSah,
  statusSah,
  type ArahanPwa,
  type HasilArahanPwa,
  type KuotaPwa,
  type OpKendali,
  type StatusPwa,
  type TargetHenti,
  type TugasPwa,
  type VersiPwa,
} from "@/lib/seneschal/kontrak";

/**
 * Klien BROWSER untuk /api/seneschal/*. Jawaban server divalidasi ulang dengan aturan kontrak yang
 * sama (gagal-tertutup); pesan galat hanya dari server PWA (teks tetap) atau teks tetap di sini.
 */

export interface GalatApi {
  galat: string;
  pesan: string;
  /** Kendali: false = aksi mungkin sudah/masih berjalan (baca `status`, jangan ulang). */
  pasti?: boolean;
  /** Kendali tidak pasti: status terbaru yang dibaca server, bila ada. */
  status?: StatusPwa | null;
  /** Arahan tidak pasti: daftar arahan terbaru yang dibaca server, bila ada (null = gagal dibaca). */
  arahan?: ArahanPwa[] | null;
  /** Atur ambang tidak pasti: kuota terbaru yang dibaca server, bila ada (null = gagal dibaca). */
  kuota?: KuotaPwa | null;
}

export type HasilApi<T> = { ok: true; data: T } | ({ ok: false } & GalatApi);

const RE_KODE = /^[A-Z_]{1,40}$/;
const PESAN_SESI = "Sesi login habis — muat ulang untuk masuk lagi";

function galatDari(body: unknown, http: number): GalatApi {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const galat = typeof b.galat === "string" && RE_KODE.test(b.galat) ? b.galat : `HTTP_${http}`;
  const pesan = typeof b.pesan === "string" && b.pesan.length <= 300 ? b.pesan : `Permintaan gagal (HTTP ${http}).`;
  const hasil: GalatApi = { galat, pesan };
  if (typeof b.pasti === "boolean") hasil.pasti = b.pasti;
  if (b.status === null || statusSah(b.status)) hasil.status = (b.status ?? null) as StatusPwa | null;
  if (b.arahan === null || daftarArahanSah(b.arahan)) hasil.arahan = (b.arahan ?? null) as ArahanPwa[] | null;
  if (b.kuota === null || kuotaSah(b.kuota)) hasil.kuota = (b.kuota ?? null) as KuotaPwa | null;
  return hasil;
}

async function minta<T>(url: string, init: RequestInit, sah: (body: Record<string, unknown>) => T | null): Promise<HasilApi<T>> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", ...init });
  } catch {
    return { ok: false, galat: "JARINGAN", pesan: "Server PWA tak terjangkau (luring?)." };
  }
  if (res.status === 401 || (res.redirected && /\.cloudflareaccess\.com$/.test(new URL(res.url).hostname))) {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    return { ok: false, galat: "SESI_HABIS", pesan: PESAN_SESI };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, galat: `HTTP_${res.status}`, pesan: `Respons server tidak terbaca (HTTP ${res.status}).` };
  }
  if (!res.ok || !body || typeof body !== "object" || (body as { ok?: unknown }).ok !== true) {
    return { ok: false, ...galatDari(body, res.status) };
  }
  const data = sah(body as Record<string, unknown>);
  return data === null ? { ok: false, galat: "JAWABAN_TIDAK_VALID", pesan: "Jawaban server tidak sesuai kontrak." } : { ok: true, data };
}

const ambilStatusSah = (b: Record<string, unknown>) => (statusSah(b.status) ? b.status : null);

export const ambilStatus = () => minta<StatusPwa>("/api/seneschal/status", {}, ambilStatusSah);

/** Daftar tugas (bentuk v2) + versi kontrak daemon (1 = daemon lama: repo/putaran/kode selalu null). */
export interface DaftarTugas {
  tugas: TugasPwa[];
  versi: VersiPwa;
}

export const ambilTugas = () =>
  minta<DaftarTugas>("/api/seneschal/tugas", {}, (b) => {
    // Op lama diminta v2 (jatuh ke v1); v3 hanya untuk op arahan, jadi `versi` tugas hanya 1 atau 2.
    if ((b.versi !== 1 && b.versi !== 2) || !daftarTugasSah(b.tugas, 2)) return null;
    const tugas = b.tugas as TugasPwa[];
    // v1: server menormalkan; kunci v2 wajib null (bukan data yang tak diminta).
    if (b.versi === 1 && tugas.some((t) => t.repo !== null || t.putaran !== null || t.kode !== null)) return null;
    return { tugas, versi: b.versi as VersiPwa };
  });

export function kirimKendali(aksi: OpKendali, slot?: TargetHenti): Promise<HasilApi<StatusPwa>> {
  const body = aksi === "henti_paksa" ? { aksi, slot, konfirmasi: "henti" } : { aksi };
  return minta<StatusPwa>(
    "/api/seneschal/kendali",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    ambilStatusSah
  );
}

/** v3: ≤ 50 arahan terbaru (tanpa teks). Daemon lama → galat `VERSI_TIDAK_DIDUKUNG`. */
export const ambilArahan = () =>
  minta<ArahanPwa[]>("/api/seneschal/arahan", {}, (b) => (daftarArahanSah(b.arahan) ? (b.arahan as ArahanPwa[]) : null));

/** v3: kirim arahan `{teks, kunci}`. Pengulangan manual WAJIB memakai kunci yang sama (idempoten). */
export function kirimArahan(teks: string, kunci: string): Promise<HasilApi<HasilArahanPwa>> {
  return minta<HasilArahanPwa>(
    "/api/seneschal/arahan",
    // Review #30 S1: kirim bentuk NFC (yang diukur penghitung UI); daemon juga menormalkan, jadi idempotensi tetap.
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ teks: teks.normalize("NFC"), kunci }) },
    (b) => (hasilArahanSah(b.arahan) ? b.arahan : null)
  );
}

/** v4: kuota mingguan. Daemon lama → galat `VERSI_TIDAK_DIDUKUNG` (tanpa versi mundur). */
export const ambilKuota = () => minta<KuotaPwa>("/api/seneschal/kuota", {}, (b) => (kuotaSah(b.kuota) ? b.kuota : null));

/** v4: atur ambang (bilangan bulat 1..100; plafon dicek daemon). Jawaban = keadaan kuota SESUDAH perubahan. */
export function kirimAmbang(ambang: number): Promise<HasilApi<KuotaPwa>> {
  return minta<KuotaPwa>(
    "/api/seneschal/kuota",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ambang }) },
    (b) => (kuotaSah(b.kuota) ? b.kuota : null)
  );
}
