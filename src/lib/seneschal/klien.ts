import { randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";

import {
  barisArahan,
  barisKuota,
  barisPermintaan,
  keV2,
  uraiAmplop,
  VERSI_API_PWA,
  VERSI_ARAHAN,
  VERSI_KUOTA,
  type ArahanPwa,
  type HasilArahanPwa,
  type KodeDaemon,
  type KuotaPwa,
  type OpPwa,
  type StatusPwa,
  type TargetHenti,
  type TugasPwa,
  type TugasPwaV1,
  type VersiPwa,
} from "@/lib/seneschal/kontrak";

/**
 * KHUSUS SERVER. Klien unix socket ke daemon Seneschal (seneschal `docs/api-pwa.md`): satu koneksi
 * per permintaan, satu baris JSON keluar, tepat satu baris jawaban yang divalidasi ketat
 * (kontrak.ts). Peer diautentikasi kernel di sisi daemon (SO_PEERCRED, uid user PWA); autentikasi
 * pemilik (JWT CF Access, middleware MG) dan CSRF sudah dikerjakan sebelum sampai sini.
 */

export const SOCKET_BAWAAN = "/run/seneschal/pwa/pwa.sock";
/** Di atas BATAS_WAKTU daemon (10 dtk, jawaban `BATAS_WAKTU`) agar kode daemon yang terlihat. */
export const BATAS_WAKTU_KLIEN_MS = 15_000;
/** `tugas` ≤ 200 entri kecil; jawaban lebih besar = tidak sah. */
export const MAKS_JAWABAN_BYTE = 256 * 1024;

/** Galat sisi klien (di luar kode daemon). */
export type GalatKlien =
  | "KONFIGURASI" // env SENESCHAL_PWA_SOCKET ter-set tetapi tidak sah (tidak absolut / ber-NUL)
  | "TIDAK_AKTIF" // socket tidak ada / koneksi ditolak: daemon belum berjalan
  | "AKSES_SOCKET" // EACCES/EPERM: user PWA bukan anggota grup socket
  | "BATAS_WAKTU_KLIEN"
  | "PUTUS" // koneksi tertutup tanpa jawaban
  | "JAWABAN_TIDAK_VALID";

export type Galat = KodeDaemon | GalatKlien;

/** `versi` = versi kontrak yang benar-benar dipakai jawaban (2, atau 1 untuk daemon lama; 3 untuk op arahan). */
export type HasilKlien<T> = { ok: true; hasil: T; versi: VersiPwa } | { ok: false; galat: Galat };

/**
 * Path socket: env `SENESCHAL_PWA_SOCKET` bila ter-set (wajib absolut, tanpa NUL), bawaan kontrak
 * bila tidak di-set/kosong. Env yang ter-set tetapi tidak sah → `null` (galat KONFIGURASI): TIDAK
 * diam-diam jatuh ke bawaan, supaya salah konfigurasi terlihat.
 */
export function pathSocket(env: NodeJS.ProcessEnv = process.env): string | null {
  const mentah = env.SENESCHAL_PWA_SOCKET;
  if (mentah === undefined || mentah.trim() === "") return SOCKET_BAWAAN;
  const p = mentah.trim();
  return path.isAbsolute(p) && !p.includes("\0") ? p : null;
}

let konfigSudahDilog = false;
/** Untuk tes. */
export function _resetLogKonfig(): void {
  konfigSudahDilog = false;
}

export interface OpsiKlien {
  path?: string;
  batasWaktuMs?: number;
  /** Untuk tes. */
  idMinta?: string;
  /** Env untuk path socket (bawaan `process.env`); diabaikan bila `path` diberikan. */
  env?: NodeJS.ProcessEnv;
  /** Log satu kali untuk galat konfigurasi (bawaan console.error). Tanpa nilai path. */
  log?: (m: string) => void;
  /** Untuk tes: paksa satu versi (tanpa negosiasi). */
  versi?: VersiPwa;
}

const idBaru = () => `hc-${randomBytes(9).toString("hex")}`;

function galatSambung(e: NodeJS.ErrnoException): GalatKlien {
  if (e.code === "ENOENT" || e.code === "ECONNREFUSED" || e.code === "ENOTDIR") return "TIDAK_AKTIF";
  if (e.code === "EACCES" || e.code === "EPERM") return "AKSES_SOCKET";
  return "PUTUS";
}

/**
 * Kirim satu op dan tunggu tepat satu jawaban. Meminta kontrak terbaru (v2); daemon lama menjawab
 * `VERSI_TIDAK_DIDUKUNG` sebelum op dijalankan (juga kendali), jadi aman diulang SEKALI dengan v1.
 * Tak pernah melempar.
 */
export async function panggil(op: OpPwa, slot: TargetHenti | undefined, opsi: OpsiKlien = {}): Promise<HasilKlien<unknown>> {
  if (opsi.versi !== undefined) return panggilVersi(op, slot, opsi, opsi.versi);
  const r = await panggilVersi(op, slot, opsi, VERSI_API_PWA);
  if (r.ok || r.galat !== "VERSI_TIDAK_DIDUKUNG") return r;
  return panggilVersi(op, slot, opsi, 1);
}

function panggilVersi(op: OpPwa, slot: TargetHenti | undefined, opsi: OpsiKlien, v: VersiPwa): Promise<HasilKlien<unknown>> {
  const id = opsi.idMinta ?? idBaru();
  let baris: string;
  try {
    baris = barisPermintaan(id, op, slot, v);
  } catch {
    return Promise.resolve({ ok: false, galat: "PROTOKOL_TIDAK_VALID" });
  }
  return kirimBaris(op, baris, id, opsi, v);
}

/**
 * v3 `arahan`/`arahan_daftar`. HANYA v3, tanpa versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum mendukung
 * arahan (op tidak dijalankan). Arg tak sah → `PROTOKOL_TIDAK_VALID` tanpa mengirim. Tak pernah melempar.
 */
export function panggilArahan(
  op: "arahan" | "arahan_daftar",
  arg: { teks: string; kunci: string } | undefined,
  opsi: OpsiKlien = {}
): Promise<HasilKlien<unknown>> {
  const id = opsi.idMinta ?? idBaru();
  let baris: string;
  try {
    baris = barisArahan(id, op, arg);
  } catch {
    return Promise.resolve({ ok: false, galat: "PROTOKOL_TIDAK_VALID" });
  }
  return kirimBaris(op, baris, id, opsi, VERSI_ARAHAN);
}

export const kirimArahan = (arg: { teks: string; kunci: string }, o?: OpsiKlien) =>
  panggilArahan("arahan", arg, o) as Promise<HasilKlien<HasilArahanPwa>>;
export const bacaArahan = (o?: OpsiKlien) => panggilArahan("arahan_daftar", undefined, o) as Promise<HasilKlien<{ arahan: ArahanPwa[] }>>;

/**
 * v4 `kuota`/`atur_ambang`. HANYA v4, tanpa versi mundur: `VERSI_TIDAK_DIDUKUNG` = daemon belum mendukung kuota
 * (op tidak dijalankan; tidak diulang). Arg tak sah → `PROTOKOL_TIDAK_VALID` tanpa mengirim. Tak pernah melempar.
 */
export function panggilKuota(op: "kuota" | "atur_ambang", ambang: number | undefined, opsi: OpsiKlien = {}): Promise<HasilKlien<unknown>> {
  const id = opsi.idMinta ?? idBaru();
  let baris: string;
  try {
    baris = barisKuota(id, op, ambang);
  } catch {
    return Promise.resolve({ ok: false, galat: "PROTOKOL_TIDAK_VALID" });
  }
  return kirimBaris(op, baris, id, opsi, VERSI_KUOTA);
}

export const bacaKuota = (o?: OpsiKlien) => panggilKuota("kuota", undefined, o) as Promise<HasilKlien<KuotaPwa>>;
export const aturAmbang = (ambang: number, o?: OpsiKlien) => panggilKuota("atur_ambang", ambang, o) as Promise<HasilKlien<KuotaPwa>>;

function kirimBaris(op: OpPwa, baris: string, id: string, opsi: OpsiKlien, v: VersiPwa): Promise<HasilKlien<unknown>> {
  const tujuan = opsi.path ?? pathSocket(opsi.env);
  if (tujuan === null) {
    if (!konfigSudahDilog) {
      konfigSudahDilog = true;
      (opsi.log ?? ((m: string) => console.error(m)))(
        "[seneschal] SENESCHAL_PWA_SOCKET tidak sah (harus path absolut tanpa NUL); permintaan ke daemon ditolak"
      );
    }
    return Promise.resolve({ ok: false, galat: "KONFIGURASI" });
  }
  return new Promise((selesai) => {
    let beres = false;
    const potongan: Buffer[] = [];
    let ukuran = 0;
    const sock = net.createConnection({ path: tujuan });
    const akhiri = (h: HasilKlien<unknown>) => {
      if (beres) return;
      beres = true;
      clearTimeout(timer);
      sock.destroy();
      selesai(h);
    };
    const timer = setTimeout(() => akhiri({ ok: false, galat: "BATAS_WAKTU_KLIEN" }), opsi.batasWaktuMs ?? BATAS_WAKTU_KLIEN_MS);
    sock.on("connect", () => sock.write(baris));
    sock.on("data", (d: Buffer) => {
      const nl = d.indexOf(0x0a);
      const bagian = nl >= 0 ? d.subarray(0, nl) : d;
      ukuran += bagian.length;
      if (ukuran > MAKS_JAWABAN_BYTE) return akhiri({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
      potongan.push(bagian);
      if (nl < 0) return;
      let teks: string;
      try {
        teks = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(potongan));
      } catch {
        return akhiri({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
      }
      const a = uraiAmplop(teks, id, op, v);
      if (!a) return akhiri({ ok: false, galat: "JAWABAN_TIDAK_VALID" });
      akhiri(a.ok ? { ok: true, hasil: a.hasil, versi: v } : { ok: false, galat: a.galat });
    });
    sock.on("error", (e: NodeJS.ErrnoException) => akhiri({ ok: false, galat: galatSambung(e) }));
    sock.on("close", () => akhiri({ ok: false, galat: "PUTUS" }));
  });
}

export const bacaStatus = (o?: OpsiKlien) => panggil("status", undefined, o) as Promise<HasilKlien<StatusPwa>>;
/** Daftar tugas dalam bentuk v2; dari daemon v1 dinormalkan (`keV2`: repo/putaran/kode null) sesudah divalidasi v1. */
export async function bacaTugas(o?: OpsiKlien): Promise<HasilKlien<{ tugas: TugasPwa[] }>> {
  const r = await panggil("tugas", undefined, o);
  if (!r.ok) return r;
  const daftar = (r.hasil as { tugas: (TugasPwa | TugasPwaV1)[] }).tugas;
  return { ok: true, versi: r.versi, hasil: { tugas: r.versi === 1 ? daftar.map(keV2) : (daftar as TugasPwa[]) } };
}
