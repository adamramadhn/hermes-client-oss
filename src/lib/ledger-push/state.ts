/**
 * KHUSUS SERVER. State persisten pemantau (pengganti kursor event):
 * <HERMES_HOME>/vault/ledger-push-state.json (file 600, dir 700), ditulis atomik
 * (tmp + rename) dan berurutan di dalam proses. Isinya hanya ID, waktu, dan
 * penghitung; tidak ada kartu atau token.
 *
 * File tidak ada → null (jalan pertama). File rusak / bentuk tak dikenal →
 * dipindah ke `<file>.rusak-<ms>` lalu null, sehingga pemantau mulai ulang dengan
 * SATU push ringkasan, bukan banjir dan bukan diam. Hanya RUSAK_KEEP salinan rusak
 * terbaru yang disimpan (untuk diagnosis); yang lebih lama dihapus.
 */
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";

export type EntryStatus =
  /** Terdeteksi, belum dikirim (antre karena batas laju, belum ada perangkat, atau menunggu coba lagi). */
  | "antre"
  /** Niat kirim sudah tercatat; bila proses mati di sini, dikirim ulang sekali (tag sama → menimpa di perangkat). */
  | "mengirim"
  | "terkirim";

export interface ApprovalEntry {
  project: string;
  dibuat: string;
  /** Pertama terlihat oleh pemantau (ISO). */
  ditemukan: string;
  /** Ditemukan saat jalan pertama / setelah state rusak → masuk satu ringkasan. */
  awal: boolean;
  status: EntryStatus;
  /**
   * Tag grup kiriman yang dicatat bersama status "mengirim". Kirim ulang setelah
   * crash memakai tag yang SAMA, sehingga notifikasi di perangkat tertimpa, bukan
   * tampil dua. null saat antre.
   */
  tag: string | null;
  /** Percobaan kirim yang gagal berturut-turut. */
  percobaan: number;
  /** Jangan coba kirim sebelum waktu ini (ISO), atau null. */
  cobaLagi: string | null;
  /** Push awal diterima ≥1 perangkat (ISO), atau null. */
  terkirim: string | null;
  pengingat: number;
  pengingatTerakhir: string | null;
}

export interface PushState {
  versi: 1;
  approvals: Record<string, ApprovalEntry>;
  /** Waktu (ISO) setiap push terkirim dalam jendela batas laju. */
  kirim: string[];
}

export type LoadResult = { state: PushState | null; rusak: boolean };

/** Jumlah salinan `<file>.rusak-<ms>` yang disimpan; yang lebih lama dihapus. */
export const RUSAK_KEEP = 5;

/** Hapus salinan rusak selain RUSAK_KEEP terbaru. Gagal hapus diabaikan (bukan alasan berhenti). */
async function pruneRusak(file: string): Promise<void> {
  const prefix = `${path.basename(file)}.rusak-`;
  const names = await readdir(path.dirname(file)).catch(() => [] as string[]);
  const old = names
    .filter((n) => n.startsWith(prefix) && /^\d{1,16}$/.test(n.slice(prefix.length)))
    .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
    .slice(RUSAK_KEEP);
  for (const n of old) await unlink(path.join(path.dirname(file), n)).catch(() => undefined);
}

export function emptyState(): PushState {
  return { versi: 1, approvals: {}, kirim: [] };
}

export function defaultStateFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(vaultDir(env), "ledger-push-state.json");
}

const APR_RE = /^APR-[1-9]\d{0,9}$/;
const PRJ_RE = /^PRJ-[1-9]\d{0,9}$/;
const STATUS: readonly EntryStatus[] = ["antre", "mengirim", "terkirim"];
const isIso = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const isIsoOrNull = (v: unknown) => v === null || isIso(v);
const TAG_RE = /^apr-[A-Za-z0-9-]{1,28}$/;
const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000;

function isEntry(v: unknown): v is ApprovalEntry {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.project === "string" &&
    PRJ_RE.test(e.project) &&
    isIso(e.dibuat) &&
    isIso(e.ditemukan) &&
    typeof e.awal === "boolean" &&
    STATUS.includes(e.status as EntryStatus) &&
    (e.tag === null || (typeof e.tag === "string" && TAG_RE.test(e.tag))) &&
    isCount(e.percobaan) &&
    isIsoOrNull(e.cobaLagi) &&
    isIsoOrNull(e.terkirim) &&
    isCount(e.pengingat) &&
    isIsoOrNull(e.pengingatTerakhir)
  );
}

/** Validasi ketat; bentuk apa pun yang tidak dikenal → null (diperlakukan rusak). */
export function parseState(raw: unknown): PushState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (s.versi !== 1) return null;
  if (!s.approvals || typeof s.approvals !== "object" || Array.isArray(s.approvals)) return null;
  if (!Array.isArray(s.kirim) || s.kirim.length > 10_000 || !s.kirim.every(isIso)) return null;
  const approvals: Record<string, ApprovalEntry> = {};
  for (const [id, entry] of Object.entries(s.approvals as Record<string, unknown>)) {
    if (!APR_RE.test(id) || !isEntry(entry)) return null;
    approvals[id] = { ...entry };
  }
  return { versi: 1, approvals, kirim: [...(s.kirim as string[])] };
}

export interface StateStore {
  readonly file: string;
  load(): Promise<LoadResult>;
  /** Melempar bila gagal; pemanggil TIDAK boleh mengirim push bila simpan gagal. */
  save(state: PushState): Promise<void>;
}

export function createStateStore(file: string = defaultStateFile()): StateStore {
  const dir = path.dirname(file);
  let chain: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.catch(() => undefined);
    return next;
  };

  return {
    file,
    load: () =>
      serialized(async (): Promise<LoadResult> => {
        let text: string;
        try {
          text = await readFile(file, "utf8");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: null, rusak: false };
          throw e;
        }
        let parsed: PushState | null = null;
        try {
          parsed = parseState(JSON.parse(text));
        } catch {
          parsed = null;
        }
        if (parsed) return { state: parsed, rusak: false };
        await rename(file, `${file}.rusak-${Date.now()}`);
        await pruneRusak(file);
        return { state: null, rusak: true };
      }),
    save: (state) =>
      serialized(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700);
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
        await chmod(tmp, 0o600);
        await rename(tmp, file);
      }),
  };
}
