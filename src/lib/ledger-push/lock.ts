/**
 * KHUSUS SERVER. Lock proses tunggal untuk pemantau push approval. Sengaja hanya
 * memakai modul `node:` (tanpa alias `@/`) agar bisa diuji dengan proses Node
 * sungguhan.
 *
 * Skema generasi: lock adalah file `<base>.<n>` (600). Yang berlaku hanya generasi
 * TERTINGGI: berisi {app, pid, start, token} (dipegang) atau {app, dilepas, token}
 * (tombstone, dilepas dengan rapi). Setiap perpindahan pemilik membuat generasi
 * berikutnya secara eksklusif DAN atomik: isi ditulis ke file sementara lalu
 * dipasang dengan link() (gagal EEXIST bila sudah ada), sehingga file generasi
 * tidak pernah terlihat kosong/setengah tertulis.
 *
 * Invarian (mencegah ABA: proses yang macet di antara "baca generasi basi" dan
 * "buat generasi berikutnya" lalu menang belakangan):
 * 1. Generasi tertinggi TIDAK PERNAH dihapus. Melepas lock = memasang tombstone di
 *    generasi berikutnya; generasi lama hanya dihapus oleh pemenang baru (yang
 *    lebih rendah dari miliknya). Jadi nomor generasi tertinggi tidak pernah turun
 *    dan tidak pernah mulai dari 1 lagi.
 * 2. Setelah link() berhasil, pemenang memeriksa ulang: generasinya HARUS yang
 *    tertinggi. Bila ada yang lebih tinggi (ia membaca keadaan yang sudah usang),
 *    file miliknya dihapus dan acquire() gagal.
 * Akibatnya: selama pemegang hidup, tidak ada yang bisa membuat generasi di atas
 * miliknya (untuk itu generasinya harus dinilai basi), dan generasi yang dibuat
 * di bawahnya selalu dibatalkan oleh langkah 2. Tidak pernah dua pemegang, dan
 * pemegang yang hidup tidak pernah kehilangan lock.
 *
 * Generasi tertinggi BASI (diambil alih) bila: tombstone, isinya rusak (termasuk
 * tanpa waktu mulai), `app` lain, PID tidak hidup, atau PID hidup tetapi waktu
 * mulai prosesnya (/proc/<pid>/stat kolom 22) berbeda, artinya PID itu sudah
 * dipakai ulang.
 *
 * /proc tak terbaca (gagal aman, tidak pernah dua pemilik):
 * - waktu mulai proses SENDIRI tak terbaca → instans ini tidak pernah mengambil lock
 *   (pemantau tidak dinyalakan; status down dengan alasan);
 * - waktu mulai PEMEGANG tak terbaca padahal PID-nya hidup (beda user, hidepid) →
 *   TIDAK diambil alih; bila pemegang itu tidak berfungsi, detaknya basi dan status
 *   down menyebut PID-nya.
 */
import { randomBytes } from "node:crypto";
import { linkSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { chmod, link, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const LOCK_APP = "hermes-client-ledger-push";

export interface LockInfo {
  app: string;
  pid: number;
  /** Waktu mulai proses (clock ticks sejak boot) dari /proc. Wajib: tanpa ini lock tidak dibuat. */
  start: string;
  token: string;
}

export interface LockDeps {
  pid: number;
  /** PID masih ada (EPERM dihitung hidup). */
  isAlive: (pid: number) => boolean;
  /** Waktu mulai proses, atau null bila tidak bisa dibaca (bukan Linux / PID tidak ada). */
  procStart: (pid: number) => string | null;
  token: () => string;
}

export function readProcStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Nama proses (kolom 2) bisa memuat spasi/kurung: ambil setelah ')' terakhir.
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const start = rest[19]; // kolom 22 = indeks 19 dihitung dari kolom 3
    return start && /^\d+$/.test(start) ? start : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const systemLockDeps = (): LockDeps => ({
  pid: process.pid,
  isAlive: pidAlive,
  procStart: readProcStart,
  token: () => randomBytes(16).toString("hex"),
});

export function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    if (
      v &&
      typeof v.app === "string" &&
      Number.isInteger(v.pid) &&
      (v.pid as number) > 0 &&
      typeof v.start === "string" &&
      /^\d{1,20}$/.test(v.start) &&
      typeof v.token === "string" &&
      v.token.length > 0
    ) {
      return v as LockInfo;
    }
  } catch {
    /* rusak */
  }
  return null;
}

export type StaleReason = "dilepas" | "rusak" | "app-lain" | "pid-mati" | "pid-dipakai-ulang" | null;

/** Tombstone: generasi tertinggi yang dilepas dengan rapi (tidak pernah dihapus, lihat invarian 1). */
export function isTombstone(text: string): boolean {
  try {
    const v = JSON.parse(text) as { app?: unknown; dilepas?: unknown };
    return Boolean(v) && v.app === LOCK_APP && v.dilepas === true;
  } catch {
    return false;
  }
}

/** Alasan lock dianggap basi, atau null bila pemiliknya masih hidup. */
export function staleReason(info: LockInfo | null, deps: Pick<LockDeps, "isAlive" | "procStart">): StaleReason {
  if (!info) return "rusak";
  if (info.app !== LOCK_APP) return "app-lain";
  if (!deps.isAlive(info.pid)) return "pid-mati";
  const now = deps.procStart(info.pid);
  // Tak terbaca padahal hidup → tidak bisa dibuktikan basi → jangan diambil alih.
  if (now !== null && now !== info.start) return "pid-dipakai-ulang";
  return null;
}

/** Alasan isi file generasi (lock atau tombstone) dianggap basi, atau null bila pemegangnya hidup. */
export function staleReasonOf(text: string, deps: Pick<LockDeps, "isAlive" | "procStart">): StaleReason {
  return isTombstone(text) ? "dilepas" : staleReason(parseLock(text), deps);
}

/** Generasi lock di antara nama file, terurut naik. */
function generationsIn(names: readonly string[], prefix: string): number[] {
  return names
    .filter((n) => n.startsWith(prefix) && /^\d{1,15}$/.test(n.slice(prefix.length)))
    .map((n) => Number(n.slice(prefix.length)))
    .sort((a, b) => a - b);
}

export async function listGenerations(base: string): Promise<number[]> {
  try {
    return generationsIn(await readdir(path.dirname(base)), `${path.basename(base)}.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Isi lock generasi tertinggi (untuk diagnosis/tes), atau null bila tidak ada lock. */
export async function readCurrentLock(base: string): Promise<{ gen: number; info: LockInfo | null; dilepas: boolean } | null> {
  const gen = (await listGenerations(base)).at(-1);
  if (gen === undefined) return null;
  try {
    const text = await readFile(`${base}.${gen}`, "utf8");
    return { gen, info: parseLock(text), dilepas: isTombstone(text) };
  } catch {
    return { gen, info: null, dilepas: false };
  }
}

export interface ProcessLock {
  readonly file: string;
  /** true bila lock kini milik instans ini. Tidak pernah melempar karena lock dipegang proses lain. */
  acquire(): Promise<boolean>;
  /** Lock generasi tertinggi di disk masih milik instans ini? */
  holds(): Promise<boolean>;
  release(): Promise<void>;
  /** Untuk handler `exit` (sinkron). */
  releaseSync(): void;
  /** Alasan pengambilalihan sejak panggilan terakhir (untuk log, sekali saja), bila ada. */
  lastTakeover(): StaleReason;
}

export function createProcessLock(base: string, deps: LockDeps = systemLockDeps()): ProcessLock {
  const ownStart = deps.procStart(deps.pid);
  const token = deps.token();
  const body = JSON.stringify({ app: LOCK_APP, pid: deps.pid, start: ownStart, token });
  const tombstone = JSON.stringify({ app: LOCK_APP, dilepas: true, token });
  const dir = path.dirname(base);
  const prefix = `${path.basename(base)}.`;

  /** Buat `<base>.<gen>` berisi `text` secara eksklusif dan atomik. false = sudah ada. */
  const createGen = async (gen: number, text: string): Promise<boolean> => {
    const tmp = `${base}.${gen}.tmp-${deps.token()}`;
    try {
      await writeFile(tmp, text, { flag: "wx", mode: 0o600 });
      await link(tmp, `${base}.${gen}`);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  };

  /** Versi sinkron untuk handler `exit`. */
  const createGenSync = (gen: number, text: string): boolean => {
    const tmp = `${base}.${gen}.tmp-${deps.token()}`;
    try {
      writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
      linkSync(tmp, `${base}.${gen}`);
      return true;
    } catch {
      return false;
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        /* sudah tidak ada */
      }
    }
  };

  /** Sisa file sementara dari proses yang mati di tengah createGen (> 1 menit). */
  const sweepTemps = async () => {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.startsWith(prefix) || !/^\d{1,15}\.tmp-/.test(name.slice(prefix.length))) continue;
      const p = path.join(dir, name);
      const st = await stat(p).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 60_000) await unlink(p).catch(() => undefined);
    }
  };
  let myGen: number | null = null;
  let takeover: StaleReason = null;

  const readGen = async (gen: number): Promise<string | null> => {
    try {
      return await readFile(`${base}.${gen}`, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  };

  const holds = async (): Promise<boolean> => {
    if (myGen === null) return false;
    return (await listGenerations(base)).at(-1) === myGen && (await readGen(myGen)) === body;
  };

  return {
    file: base,
    holds,
    lastTakeover: () => {
      const reason = takeover;
      takeover = null;
      return reason;
    },
    async acquire() {
      if (ownStart === null) return false; // /proc sendiri tak terbaca: tidak pernah memegang lock
      if (await holds()) return true;
      myGen = null;
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      for (let attempt = 0; attempt < 8; attempt++) {
        const top = (await listGenerations(base)).at(-1);
        let reason: StaleReason = null;
        if (top !== undefined) {
          const text = await readGen(top);
          if (text === null) continue; // generasi lebih tinggi muncul dan yang ini dibersihkan: pindai ulang
          reason = staleReasonOf(text, deps);
          if (!reason) return false; // pemilik hidup
        }
        const next = (top ?? 0) + 1;
        if (!(await createGen(next, body))) continue; // kalah balapan: pindai ulang
        // Invarian 2: bacaan kita bisa sudah usang (proses macet di antara baca dan link).
        // Generasi kita harus yang tertinggi; bila tidak, batalkan tanpa menyentuh yang lain.
        if ((await listGenerations(base)).at(-1) !== next) {
          await unlink(`${base}.${next}`).catch(() => undefined);
          continue;
        }
        myGen = next;
        if (reason && reason !== "dilepas") takeover = reason;
        // Generasi lama dibersihkan setelah menang; generasi tertinggi (milik kita) tidak tersentuh.
        for (const g of await listGenerations(base)) if (g < next) await unlink(`${base}.${g}`).catch(() => undefined);
        await sweepTemps();
        return true;
      }
      return false;
    },
    async release() {
      const gen = myGen;
      if (gen === null) return;
      const mine = await holds().catch(() => false);
      myGen = null;
      if (!mine) return;
      // Invarian 1: tombstone di generasi berikutnya; generasi milik kita (kini di bawahnya) boleh dihapus.
      if (await createGen(gen + 1, tombstone).catch(() => false)) await unlink(`${base}.${gen}`).catch(() => undefined);
    },
    releaseSync() {
      const gen = myGen;
      myGen = null;
      if (gen === null) return;
      try {
        const top = generationsIn(readdirSync(dir), prefix).at(-1);
        if (top !== gen || readFileSync(`${base}.${gen}`, "utf8") !== body) return;
        if (createGenSync(gen + 1, tombstone)) unlinkSync(`${base}.${gen}`);
      } catch {
        /* sudah tidak ada */
      }
    },
  };
}
