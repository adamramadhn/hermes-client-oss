/**
 * Regresi deterministik bug "dua pemenang" (ditemukan uji beban 300× empat proses:
 * ['MENANG:-', 'MENANG:rusak']). Dulu lock dibuat dengan writeFile "wx" = buat
 * file LALU tulis isi; pembaca di celah itu melihat file kosong, menilainya rusak,
 * dan ikut menang. Di sini setiap writeFile eksklusif dibuat lambat (file terlihat
 * kosong 30 ms) agar celah itu selalu terbuka: kode yang benar tidak pernah
 * menampilkan file generasi setengah jadi, jadi tetap tepat satu pemenang.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const writeFile: typeof real.writeFile = async (file, data, options) => {
    const opts = typeof options === "object" && options !== null ? options : {};
    if ((opts as { flag?: string }).flag === "wx") {
      await real.writeFile(file, "", opts); // dibuat eksklusif, MASIH kosong
      await new Promise((r) => setTimeout(r, 30));
      return real.writeFile(file, data, { mode: (opts as { mode?: number }).mode });
    }
    return real.writeFile(file, data, options);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});

const { createProcessLock, isTombstone } = await import("@/lib/ledger-push/lock");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ledger-lock-atomic-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const deps = (pid: number) => ({ pid, isAlive: () => true, procStart: (p: number) => String(5000 + p), token: () => `t-${pid}-${Math.random()}` });

describe("pembuatan lock atomik", () => {
  it("empat pesaing, tulis lambat → tepat satu pemenang, berulang 20 kali", async () => {
    const file = path.join(dir, "ledger-push.lock");
    for (let round = 0; round < 20; round++) {
      const locks = [200, 201, 202, 203].map((pid) => createProcessLock(file, deps(pid)));
      const won = await Promise.all(locks.map((l, i) => new Promise<boolean>((r) => setTimeout(() => r(l.acquire()), i * 5))));
      expect(won.filter(Boolean)).toHaveLength(1);
      expect((await Promise.all(locks.map((l) => l.holds()))).filter(Boolean)).toHaveLength(1);
      await Promise.all(locks.map((l) => l.release()));
      // Rilis memasang tombstone; generasi tertinggi tidak pernah dihapus (anti-ABA).
      const left = (await readdir(dir)).filter((f) => /\.lock\.\d+$/.test(f));
      expect(left).toHaveLength(1);
      expect(isTombstone(await readFile(path.join(dir, left[0]), "utf8"))).toBe(true);
    }
  });
});
