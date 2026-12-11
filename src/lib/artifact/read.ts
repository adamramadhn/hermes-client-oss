/**
 * KHUSUS SERVER. Inti GET /api/artifact: baca SATU berkas yang dipreview dengan hak user service PWA,
 * tanpa celah cek-lalu-baca.
 *
 * Masalah yang ditutup (review T5a S1): `realpath` → cek → `stat/readFile(real)` membuat kernel
 * menyelesaikan path LAGI saat membaca, jadi komponen direktori yang ditukar dengan symlink tepat
 * setelah cek (mis. `out/` → `vault/pwa-secrets`) membuat berkas rahasia terbaca walau cek lolos.
 *
 * Urutan sekarang:
 *   1. klasifikasi path yang diminta + cek awal pada `realpath` (penolakan murah, pesan rapi);
 *   2. `open(real, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)`: komponen terakhir symlink → gagal (ELOOP);
 *      FIFO tidak memblokir;
 *   3. path NYATA berkas yang SUDAH terbuka = `realpath(/proc/self/fd/<fd>)`; penjaga
 *      (`realPathDenied` + denylist `classifyArtifactPath`) dijalankan ULANG pada path itu. Apa pun yang
 *      ditukar sesudah langkah 1 terlihat di sini, karena inilah inode yang akan dibaca;
 *   4. `fstat` (bukan berkas biasa → 404, hardlink nlink > 1 → 403) + baca dari handle yang sama
 *      (≤ MAX_BYTES + 1 byte; berkas yang tumbuh → 413).
 * /proc tidak terbaca → ditolak (gagal-tertutup).
 */
import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";

import { classifyArtifactPath, type ArtifactKind } from "@/lib/artifact/classify";
import { realPathDenied } from "@/lib/artifact/realpath-guard";
import { vaultDir } from "@/lib/vault/paths";

export const MAX_BYTES = 2_000_000;
/** Deteksi biner: byte 0x00 di 8KB pertama. */
const BINARY_SNIFF_BYTES = 8192;

export type ArtifactResult =
  | {
      status: 200;
      body: {
        ok: true;
        path: string;
        name: string;
        dir: string;
        size: number;
        mtimeMs: number;
        kind: ArtifactKind;
        mime: string;
        content?: string;
        dataUrl?: string;
      };
    }
  | { status: 400 | 403 | 404 | 413 | 415; body: { ok: false; reason: string } };

/** Hanya untuk uji: dipanggil tepat setelah cek awal, sebelum `open` (jendela race). */
export interface ArtifactHooks {
  afterCheck?: () => Promise<void> | void;
}

const fail = (reason: string, status: 400 | 403 | 404 | 413 | 415): ArtifactResult => ({ status, body: { ok: false, reason } });

function denied(p: string, vaults: readonly string[]): boolean {
  if (realPathDenied(p, vaults)) return true;
  const c = classifyArtifactPath(p);
  return !c.ok && c.status === 403;
}

async function readCapped(fh: FileHandle): Promise<Buffer | null> {
  const buf = Buffer.alloc(MAX_BYTES + 1);
  let n = 0;
  for (;;) {
    const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
    if (bytesRead === 0) break;
    n += bytesRead;
    if (n > MAX_BYTES) return null;
  }
  return buf.subarray(0, n);
}

export async function readArtifact(raw: string, hooks: ArtifactHooks = {}): Promise<ArtifactResult> {
  const cls = classifyArtifactPath(raw);
  // 415 = "ekstensi tidak dikenal": jangan ditolak dulu, berkas teks tanpa ekstensi di-sniff.
  if (!cls.ok && cls.status !== 415) return fail(cls.reason, cls.status);

  let vaults: string[];
  try {
    const vault = vaultDir();
    vaults = [vault, await realpath(vault).catch(() => vault)];
  } catch {
    return fail("Path dilarang", 403); // HERMES_HOME tidak sah: vault tak bisa dijaga
  }

  let real: string;
  try {
    real = await realpath(raw);
  } catch {
    return fail("File tidak ditemukan", 404);
  }
  if (denied(real, vaults)) return fail("Path dilarang", 403);

  await hooks.afterCheck?.();

  let fh: FileHandle;
  try {
    fh = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return fail("File tidak ditemukan", 404);
  }
  try {
    let opened: string;
    try {
      opened = await realpath(`/proc/self/fd/${fh.fd}`);
    } catch {
      return fail("Path tidak bisa diverifikasi", 403);
    }
    if (denied(opened, vaults)) return fail("Path dilarang", 403);

    const stats = await fh.stat();
    if (!stats.isFile()) return fail("Bukan file biasa", 404);
    // Hardlink (mis. nama lain untuk berkas vault di luar direktori vault) tidak terlihat dari path.
    if (stats.nlink > 1) return fail("Path dilarang", 403);
    if (stats.size > MAX_BYTES) return fail("File terlalu besar (>2 MB)", 413);
    const buffer = await readCapped(fh);
    if (buffer === null) return fail("File terlalu besar (>2 MB)", 413);

    let kind: ArtifactKind;
    let mime: string;
    if (cls.ok) {
      kind = cls.kind;
      mime = cls.mime;
    } else {
      if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return fail("File biner tidak bisa dipreview", 415);
      kind = "text";
      mime = "text/plain";
    }
    const base = { ok: true as const, path: raw, name: basename(raw), dir: dirname(raw), size: buffer.length, mtimeMs: stats.mtimeMs, kind, mime };
    return {
      status: 200,
      body:
        kind === "image"
          ? { ...base, dataUrl: `data:${mime};base64,${buffer.toString("base64")}` }
          : { ...base, content: buffer.toString("utf8") },
    };
  } catch {
    return fail("File tidak ditemukan", 404);
  } finally {
    await fh.close().catch(() => undefined);
  }
}
