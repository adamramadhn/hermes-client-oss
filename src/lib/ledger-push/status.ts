/**
 * KHUSUS SERVER. Detak status pemantau: <HERMES_HOME>/vault/ledger-push-status.json
 * (600), ditulis pemilik lock setiap siklus. Pembaca (rute /ledger, /api/gw/health)
 * menilai dari isi file + umur detak, BUKAN dari flag di memori, sehingga
 * pemantau yang macet, mati, atau tidak pernah jalan terbaca "down".
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { LedgerErrorKind, LedgerPushStatus } from "@/lib/ledger/types";
import { watchConfigFromEnv, type WatchConfigResult } from "@/lib/ledger-push/config";
import { pidAlive, readCurrentLock, readProcStart } from "@/lib/ledger-push/lock";
import { webPushConfig } from "@/lib/push/send";
import { vaultDir } from "@/lib/vault/paths";

export interface Heartbeat {
  versi: 1;
  /** Siklus terakhir dimulai (ISO). */
  cek: string;
  /** Daftar waiting terakhir berhasil dibaca (ISO), atau null. */
  sukses: string | null;
  galat: LedgerErrorKind | "state" | null;
  menunggu: number | null;
  perangkat: number;
  /** Kiriman berturut-turut yang tidak diterima perangkat mana pun (padahal ada perangkat). */
  gagalBeruntun: number;
  /**
   * true = detak saat start rusak/terpotong/kosong (riwayat kegagalan tidak diketahui):
   * status down sampai satu push benar-benar diterima perangkat. Opsional demi detak lama.
   */
  menungguPushSukses?: boolean;
}

export const GAGAL_BERUNTUN_DOWN = 3;

export function defaultStatusFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(vaultDir(env), "ledger-push-status.json");
}

export async function writeHeartbeat(file: string, hb: Heartbeat): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(hb), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

const GALAT = new Set(["config", "unreachable", "timeout", "auth", "forbidden", "notfound", "conflict", "validation", "upstream", "access", "access-config", "too-large", "state"]);

export function parseHeartbeat(text: string): Heartbeat | null {
  try {
    const h = JSON.parse(text) as Partial<Heartbeat>;
    const iso = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
    const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
    if (
      h &&
      h.versi === 1 &&
      iso(h.cek) &&
      (h.sukses === null || iso(h.sukses)) &&
      (h.galat === null || GALAT.has(h.galat as string)) &&
      (h.menunggu === null || count(h.menunggu)) &&
      count(h.perangkat) &&
      count(h.gagalBeruntun) &&
      (h.menungguPushSukses === undefined || typeof h.menungguPushSukses === "boolean")
    ) {
      return h as Heartbeat;
    }
  } catch {
    /* rusak */
  }
  return null;
}

export async function readHeartbeat(file: string): Promise<Heartbeat | null> {
  try {
    return parseHeartbeat(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Detak saat start pemantau: "tidak-ada" (belum pernah jalan) dibedakan dari "rusak"
 * (kosong, terpotong, JSON/isi tidak valid, atau tidak terbaca selain ENOENT). Detak
 * rusak berarti riwayat kegagalan push tidak diketahui → dipulihkan konservatif.
 */
export type StartHeartbeat = { kind: "tidak-ada" } | { kind: "rusak" } | { kind: "ok"; hb: Heartbeat };

export async function readStartHeartbeat(file: string): Promise<StartHeartbeat> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { kind: "tidak-ada" } : { kind: "rusak" };
  }
  const hb = parseHeartbeat(text);
  return hb ? { kind: "ok", hb } : { kind: "rusak" };
}

const GALAT_TEKS: Record<string, string> = {
  unreachable: "Cairn tak terjangkau",
  timeout: "Cairn habis waktu",
  auth: "Cairn menolak CAIRN_TOKEN_WATCH (401)",
  forbidden: "Cairn menolak akses (403)",
  config: "konfigurasi Cairn tidak valid",
  state: "file state tidak bisa dibaca/ditulis",
};

/** Alasan bila /proc proses ini tak terbaca: tanpa waktu mulai proses, lock proses tunggal tidak bisa dijamin. */
export const PROC_ALASAN = "nonaktif: /proc/<pid>/stat tidak terbaca; proses tunggal tidak bisa dijamin";

/** Detak dianggap basi setelah 3× interval poll (minimal 2 menit). */
export const staleAfterMs = (pollMs: number) => Math.max(3 * pollMs, 120_000);

/**
 * Detak bertanggal lebih dari ini di depan jam sekarang = tidak bisa dipercaya
 * (jam sistem mundur, file disalin dari mesin lain, atau rusak). Tanpa batas ini
 * detak "masa depan" terbaca segar terus walau pemantau sudah mati.
 */
export const FUTURE_TOLERANCE_MS = 60_000;

/** `iso` lebih dari FUTURE_TOLERANCE_MS di depan `now`. */
export const isAhead = (iso: string | null, now: Date) => iso !== null && Date.parse(iso) - now.getTime() > FUTURE_TOLERANCE_MS;

export const MENUNGGU_PUSH_ALASAN = "detak status rusak saat start; menunggu satu push sukses ke perangkat";

export function evaluateStatus(input: {
  config: WatchConfigResult;
  vapid: boolean;
  /** /proc/<pid>/stat proses ini terbaca (syarat lock proses tunggal). */
  procOk: boolean;
  heartbeat: Heartbeat | null;
  /** Keterangan pemegang lock bila detak basi, mis. PID yang tidak bisa diverifikasi. */
  lockNote?: string | null;
  now: Date;
}): LedgerPushStatus {
  const { config, vapid, procOk, heartbeat: hb, now } = input;
  const note = input.lockNote ? `; ${input.lockNote}` : "";
  const base = { fetchedAt: now.toISOString(), suksesTerakhir: hb?.sukses ?? null, menunggu: hb?.menunggu ?? null };
  const down = (ringkas: string): LedgerPushStatus => ({ ...base, status: "down", ringkas });
  if (!config.ok) return down(`nonaktif: ${config.alasan}`);
  if (!vapid) return down("nonaktif: Web Push (VAPID) belum dikonfigurasi");
  if (!procOk) return down(PROC_ALASAN);
  if (!hb) return down(`pemantau belum pernah berjalan${note}`);
  const future = "detak bertanggal di masa depan (jam sistem mundur?)";
  if (isAhead(hb.cek, now) || isAhead(hb.sukses, now)) return down(future);
  const limit = staleAfterMs(config.config.pollMs);
  if (now.getTime() - Date.parse(hb.cek) > limit) return down(`pemantau berhenti (tidak ada detak)${note}`);
  // `sukses` jauh di depan `cek` pada detak yang sama = jam mundur selagi proses hidup
  // (siklus gagal menulis cek baru, sukses masih dari jam lama). Normalnya sukses ≤ cek +
  // durasi satu siklus.
  if (isAhead(hb.sukses, new Date(Date.parse(hb.cek)))) return down(future);
  if (!hb.sukses || now.getTime() - Date.parse(hb.sukses) > limit) {
    return down(`gagal membaca Cairn: ${hb.galat ? (GALAT_TEKS[hb.galat] ?? hb.galat) : "belum pernah sukses"}`);
  }
  if (hb.perangkat === 0) return down("belum ada perangkat berlangganan push");
  if (hb.menungguPushSukses) return down(MENUNGGU_PUSH_ALASAN);
  if (hb.gagalBeruntun >= GAGAL_BERUNTUN_DOWN) return down(`push gagal ${hb.gagalBeruntun}× berturut-turut`);
  return { ...base, status: "ok", ringkas: "aktif" };
}

export function defaultLockBase(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(vaultDir(env), "ledger-push.lock");
}

/**
 * Keterangan pemegang lock untuk status "down": hanya bila pemegangnya hidup tetapi
 * waktu mulainya tidak bisa dibaca (beda user / hidepid), karena lock seperti itu
 * sengaja TIDAK diambil alih.
 */
export async function lockNote(base: string, deps = { isAlive: pidAlive, procStart: readProcStart }): Promise<string | null> {
  const current = await readCurrentLock(base).catch(() => null);
  const info = current?.info;
  if (!info || !deps.isAlive(info.pid) || deps.procStart(info.pid) !== null) return null;
  return `lock dipegang PID ${info.pid} yang tidak bisa diverifikasi lewat /proc`;
}

/** Status dari env + file detak saat ini. Tidak pernah melempar. */
export async function currentPushStatus(env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): Promise<LedgerPushStatus> {
  const config = watchConfigFromEnv(env);
  if (!config.ok) {
    // Termasuk HERMES_HOME tidak sah: jangan menyentuh path vault sama sekali.
    return evaluateStatus({ config, vapid: webPushConfig().enabled, procOk: true, heartbeat: null, now });
  }
  return evaluateStatus({
    config,
    vapid: webPushConfig().enabled,
    procOk: readProcStart(process.pid) !== null,
    heartbeat: await readHeartbeat(defaultStatusFile(env)),
    lockNote: await lockNote(defaultLockBase(env)),
    now,
  });
}
