import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_BYTES, readArtifact } from "@/lib/artifact/read";

/**
 * Review T5a S1: celah cek-lalu-baca. Hook `afterCheck` berjalan tepat di jendela antara cek awal
 * dan `open`, jadi race-nya deterministik. Setiap pertukaran harus berakhir ditolak, tanpa isi rahasia.
 */
let dir: string;
let home: string;
let out: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-art-race-"));
  home = path.join(dir, "home");
  mkdirSync(path.join(home, "vault", "pwa-secrets"), { recursive: true });
  writeFileSync(path.join(home, "vault", "pwa-secrets", "kunci"), "RAHASIA-VAULT\n");
  out = path.join(dir, "out");
  mkdirSync(path.join(out, "sw"), { recursive: true });
  writeFileSync(path.join(out, "sw", "kunci"), "isi biasa\n"); // tanpa ekstensi: di-sniff sebagai teks
  vi.stubEnv("HERMES_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const target = () => path.join(out, "sw", "kunci");
const leaks = (r: unknown) => JSON.stringify(r).includes("RAHASIA");

describe("readArtifact: race cek-lalu-baca (S1)", () => {
  it("tanpa pertukaran: berkas tanpa ekstensi dibaca sebagai teks", async () => {
    const r = await readArtifact(target());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, kind: "text", content: "isi biasa\n" });
  });

  it("PoC: direktori sw/ ditukar dengan symlink ke vault/pwa-secrets tepat setelah cek → 403", async () => {
    const r = await readArtifact(target(), {
      afterCheck: () => {
        renameSync(path.join(out, "sw"), path.join(out, "sw-lama"));
        symlinkSync(path.join(home, "vault", "pwa-secrets"), path.join(out, "sw"));
      },
    });
    expect(r.status).toBe(403);
    expect(leaks(r)).toBe(false);
  });

  it("berkas terakhir ditukar dengan symlink ke rahasia → O_NOFOLLOW menolak (404), tanpa isi", async () => {
    const r = await readArtifact(target(), {
      afterCheck: () => {
        rmSync(target());
        symlinkSync(path.join(home, "vault", "pwa-secrets", "kunci"), target());
      },
    });
    expect(r.status).toBe(404);
    expect(leaks(r)).toBe(false);
  });

  it("direktori ditukar dengan symlink ke /proc/self → 403", async () => {
    writeFileSync(path.join(out, "sw", "status"), "biasa\n");
    const r = await readArtifact(path.join(out, "sw", "status"), {
      afterCheck: () => {
        renameSync(path.join(out, "sw"), path.join(out, "sw-lama"));
        symlinkSync("/proc/self", path.join(out, "sw"));
      },
    });
    expect(r.status).toBe(403);
  });

  it("ditukar dengan FIFO bernama sama → tidak menggantung, 404", async () => {
    const r = await readArtifact(target(), {
      afterCheck: () => {
        rmSync(target());
        execFileSync("mkfifo", [target()]);
      },
    });
    expect(r.status).toBe(404);
  });
});

describe("readArtifact: hardlink", () => {
  it("nama lain (hardlink) berkas vault di luar vault → 403 tanpa isi", async () => {
    linkSync(path.join(home, "vault", "pwa-secrets", "kunci"), path.join(out, "salinan"));
    const r = await readArtifact(path.join(out, "salinan"));
    expect(r.status).toBe(403);
    expect(leaks(r)).toBe(false);
  });
});

describe("readArtifact: batas dan konfigurasi", () => {
  it("berkas > MAX_BYTES → 413", async () => {
    writeFileSync(path.join(out, "besar.txt"), Buffer.alloc(MAX_BYTES + 10, 0x61));
    expect((await readArtifact(path.join(out, "besar.txt"))).status).toBe(413);
  });

  it("HERMES_HOME tidak sah → 403 (vault tak bisa dijaga)", async () => {
    vi.stubEnv("HERMES_HOME", "relatif/home");
    expect((await readArtifact(target())).status).toBe(403);
  });

  it("biner (byte NUL) tanpa ekstensi → 415", async () => {
    writeFileSync(path.join(out, "biner"), Buffer.from([1, 0, 2]));
    expect((await readArtifact(path.join(out, "biner"))).status).toBe(415);
  });
});
