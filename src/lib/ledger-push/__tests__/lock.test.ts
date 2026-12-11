import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createProcessLock, isTombstone, LOCK_APP, readCurrentLock, readProcStart, staleReason, type LockDeps } from "@/lib/ledger-push/lock";

const LOCK_TS = path.join(process.cwd(), "src/lib/ledger-push/lock.ts");
/**
 * Proses anak menjalankan lock.ts yang SAMA, dikompilasi ke JavaScript biasa sekali
 * per file tes (esbuild bawaan vite/vitest), lalu dijalankan `node` tanpa flag.
 * Dulu memakai `--experimental-strip-types`, yang tidak ada di Node 20 (CI).
 */
let lockJs = "";
let buildDir = "";
beforeAll(async () => {
  buildDir = await mkdtemp(path.join(tmpdir(), "ledger-lock-js-"));
  lockJs = path.join(buildDir, "lock.mjs");
  await build({ entryPoints: [LOCK_TS], outfile: lockJs, format: "esm", platform: "node", target: "node20", bundle: false, logLevel: "silent" });
});
afterAll(async () => {
  if (buildDir) await rm(buildDir, { recursive: true, force: true });
});
/** Uji beban: LOCK_STRESS_REPEATS=300 mengulang tes proses sungguhan (bawaan 0 = sekali). */
const REPEATS = Number(process.env.LOCK_STRESS_REPEATS || 0);

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ledger-lock-"));
  file = path.join(dir, "ledger-push.lock");
});
/** Proses anak yang dibuat tes; yang masih hidup dibunuh di afterEach (tidak ada proses yatim bila tes gagal/dibatalkan). */
const children = new Set<ChildProcess>();
afterEach(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  children.clear();
  await rm(dir, { recursive: true, force: true });
});

/** Proses palsu: tabel pid → waktu mulai; pid tanpa entri = mati. */
function fakeProcs(table: Record<number, string>) {
  let n = 0;
  return (pid: number): LockDeps => ({
    pid,
    isAlive: (p) => p in table,
    procStart: (p) => table[p] ?? null,
    token: () => `tok-${pid}-${n++}`,
  });
}

const lockBody = (pid: number, start: string | null, token = "lama", app = LOCK_APP) => JSON.stringify({ app, pid, start, token });

describe("lockfile: dasar", () => {
  it("acquire membuat file 600 berisi app/pid/start/token; holds; release memasang tombstone di generasi berikutnya", async () => {
    const deps = fakeProcs({ 100: "5000" });
    const lock = createProcessLock(file, deps(100));
    expect(await lock.acquire()).toBe(true);
    expect(await lock.holds()).toBe(true);
    expect((await stat(`${file}.1`)).mode & 0o777).toBe(0o600);
    expect(await readCurrentLock(file)).toMatchObject({ gen: 1, info: { app: LOCK_APP, pid: 100, start: "5000" } });
    expect(await lock.acquire()).toBe(true); // idempoten
    await lock.release();
    expect(await lock.holds()).toBe(false);
    // Generasi tertinggi tidak pernah dihapus: rilis = tombstone gen 2 (nomor tidak mulai dari 1 lagi).
    expect(await readdir(dir)).toEqual(["ledger-push.lock.2"]);
    expect(await readCurrentLock(file)).toMatchObject({ gen: 2, info: null, dilepas: true });
    expect((await stat(`${file}.2`)).mode & 0o777).toBe(0o600);
  });

  it("direktori vault belum ada → dibuat 700, lock tetap bisa diambil", async () => {
    const base = path.join(dir, "baru", "vault", "ledger-push.lock");
    const lock = createProcessLock(base, fakeProcs({ 100: "5000" })(100));
    expect(await lock.acquire()).toBe(true);
    expect((await stat(path.dirname(base))).mode & 0o777).toBe(0o700);
    expect((await stat(`${base}.1`)).mode & 0o777).toBe(0o600);
  });

  it("file sementara bukan generasi; sisa lama (> 1 mnt) dibersihkan pemilik baru, yang baru dibiarkan", async () => {
    const { utimes } = await import("node:fs/promises");
    await writeFile(`${file}.5.tmp-lama`, "x");
    await writeFile(`${file}.5.tmp-baru`, "x");
    const old = new Date(Date.now() - 5 * 60_000);
    await utimes(`${file}.5.tmp-lama`, old, old);
    const lock = createProcessLock(file, fakeProcs({ 100: "5000" })(100));
    expect(await lock.acquire()).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["ledger-push.lock.1", "ledger-push.lock.5.tmp-baru"]);
  });

  it("pemilik hidup → proses lain TIDAK mengambil alih", async () => {
    const deps = fakeProcs({ 100: "5000", 200: "6000" });
    const a = createProcessLock(file, deps(100));
    const b = createProcessLock(file, deps(200));
    expect(await a.acquire()).toBe(true);
    expect(await b.acquire()).toBe(false);
    expect(await b.holds()).toBe(false);
    expect(await a.holds()).toBe(true);
    await b.release(); // bukan miliknya: tidak menghapus, tidak memasang tombstone
    expect(await a.holds()).toBe(true);
    expect(await readdir(dir)).toEqual(["ledger-push.lock.1"]);
  });
});

describe("lockfile: basi", () => {
  it("PID basi (proses mati mendadak) → diambil alih, alasan pid-mati", async () => {
    await writeFile(`${file}.7`, lockBody(4242, "1"), { mode: 0o600 });
    const lock = createProcessLock(file, fakeProcs({ 200: "6000" })(200));
    expect(await lock.acquire()).toBe(true);
    expect(lock.lastTakeover()).toBe("pid-mati");
    expect(lock.lastTakeover()).toBeNull(); // dicatat sekali saja
    expect(await readCurrentLock(file)).toMatchObject({ gen: 8, info: { pid: 200 } });
    expect(await readdir(dir)).toEqual(["ledger-push.lock.8"]); // generasi basi tidak tertinggal
  });

  it("PID dipakai ulang proses lain (waktu mulai berbeda) → diambil alih", async () => {
    await writeFile(`${file}.1`, lockBody(300, "1111"), { mode: 0o600 });
    const lock = createProcessLock(file, fakeProcs({ 200: "6000", 300: "9999" })(200));
    expect(await lock.acquire()).toBe(true);
    expect(lock.lastTakeover()).toBe("pid-dipakai-ulang");
  });

  it.each([
    ["rusak", "bukan json", "rusak"],
    ["kosong", "", "rusak"],
    ["app lain", lockBody(300, "1111", "x", "aplikasi-lain"), "app-lain"],
  ])("lock %s → diambil alih", async (_label, text, reason) => {
    await writeFile(`${file}.1`, text, { mode: 0o600 });
    const lock = createProcessLock(file, fakeProcs({ 200: "6000", 300: "1111" })(200));
    expect(await lock.acquire()).toBe(true);
    expect(lock.lastTakeover()).toBe(reason);
  });

  it("/proc pemegang tak terbaca: hidup → TIDAK basi (tidak pernah dua pemilik); mati → pid-mati", () => {
    const unreadable = { isAlive: () => true, procStart: () => null };
    expect(staleReason({ app: LOCK_APP, pid: 1, start: "5", token: "t" }, unreadable)).toBeNull();
    expect(staleReason({ app: LOCK_APP, pid: 1, start: "5", token: "t" }, { ...unreadable, isAlive: () => false })).toBe("pid-mati");
  });

  it("/proc pemegang tak terbaca padahal hidup → proses lain tetap siaga", async () => {
    await writeFile(`${file}.1`, lockBody(300, "1111"), { mode: 0o600 });
    const deps: LockDeps = { pid: 200, isAlive: () => true, procStart: (p) => (p === 200 ? "6000" : null), token: () => "t200" };
    const lock = createProcessLock(file, deps);
    expect(await lock.acquire()).toBe(false);
    expect(await readdir(dir)).toEqual(["ledger-push.lock.1"]);
  });

  it("/proc SENDIRI tak terbaca → tidak pernah memegang lock (walau tidak ada lock sama sekali)", async () => {
    const deps: LockDeps = { pid: 200, isAlive: () => true, procStart: () => null, token: () => "t200" };
    const lock = createProcessLock(file, deps);
    expect(await lock.acquire()).toBe(false);
    expect(await lock.holds()).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it("lock tanpa waktu mulai (start null / bukan angka) → rusak → diambil alih", async () => {
    for (const start of [null, "abc", ""]) {
      for (const f of await readdir(dir)) await rm(path.join(dir, f), { force: true });
      await writeFile(`${file}.1`, JSON.stringify({ app: LOCK_APP, pid: 300, start, token: "x" }), { mode: 0o600 });
      const lock = createProcessLock(file, fakeProcs({ 200: "6000", 300: "1111" })(200));
      expect(await lock.acquire()).toBe(true);
      expect(lock.lastTakeover()).toBe("rusak");
    }
  });

  it("dua proses berebut lock basi yang sama secara bersamaan → tepat satu menang", async () => {
    for (let round = 0; round < 50; round++) {
      await writeFile(`${file}.1`, lockBody(4242, "1"), { mode: 0o600 });
      const deps = fakeProcs({ 200: "6000", 201: "6001", 202: "6002", 203: "6003" });
      const locks = [200, 201, 202, 203].map((pid) => createProcessLock(file, deps(pid)));
      const won = await Promise.all(locks.map((l) => l.acquire()));
      expect(won.filter(Boolean)).toHaveLength(1);
      const holders = await Promise.all(locks.map((l) => l.holds()));
      expect(holders.filter(Boolean)).toHaveLength(1);
      expect(won).toEqual(holders);
      expect(await readdir(dir)).toEqual(["ledger-push.lock.2"]);
      await rm(`${file}.2`);
    }
  });

  it("pemilik kehilangan lock (diambil alih) → holds() false pada siklus berikutnya", async () => {
    const deps = fakeProcs({ 100: "5000", 200: "6000" });
    const a = createProcessLock(file, deps(100));
    expect(await a.acquire()).toBe(true);
    await writeFile(`${file}.2`, lockBody(200, "6000", "milik-b"));
    expect(await a.holds()).toBe(false);
    expect(await a.acquire()).toBe(false); // pemilik generasi 2 hidup
  });

  it("dilepas lalu diambil lagi; proses lain langsung bisa mengambil setelah rilis; generasi terus naik", async () => {
    const deps = fakeProcs({ 100: "5000", 200: "6000" });
    const a = createProcessLock(file, deps(100));
    const b = createProcessLock(file, deps(200));
    expect(await a.acquire()).toBe(true);
    expect(await b.acquire()).toBe(false);
    await a.release();
    expect(await b.acquire()).toBe(true);
    expect(b.lastTakeover()).toBeNull(); // tombstone bukan "lock basi"
    expect(await a.acquire()).toBe(false);
    expect(await readdir(dir)).toEqual(["ledger-push.lock.3"]); // 1 = a, 2 = tombstone a, 3 = b
    await b.release();
    expect(await readdir(dir)).toEqual(["ledger-push.lock.4"]);
    expect(isTombstone(await (await import("node:fs/promises")).readFile(`${file}.4`, "utf8"))).toBe(true);
  });

  it("dua proses berebut saat belum ada lock sama sekali → tepat satu menang", async () => {
    for (let round = 0; round < 50; round++) {
      const deps = fakeProcs({ 200: "6000", 201: "6001", 202: "6002", 203: "6003" });
      const locks = [200, 201, 202, 203].map((pid) => createProcessLock(file, deps(pid)));
      const won = await Promise.all(locks.map((l) => l.acquire()));
      expect(won.filter(Boolean)).toHaveLength(1);
      await Promise.all(locks.map((l) => l.release()));
      expect(await readdir(dir)).toEqual(["ledger-push.lock.2"]); // tombstone pemenang
      await rm(`${file}.2`);
    }
  });
});

// ── proses sungguhan ────────────────────────────────────────────────────────
/** Proses Node yang mengambil lock (lock.ts yang sama, dikompilasi esbuild ke JS biasa) lalu menunggu. */
function lockProcess(lockFile: string, holdMs: number): { child: ChildProcess; result: Promise<string>; exited: Promise<void> } {
  const script = `
    const m = await import(${JSON.stringify(lockJs)});
    const l = m.createProcessLock(${JSON.stringify(lockFile)});
    const ok = await l.acquire();
    process.stdout.write((ok ? "MENANG" : "KALAH") + ":" + (l.lastTakeover() ?? "-") + "\\n");
    setTimeout(async () => { if (ok) await l.release(); process.exit(0); }, ${holdMs});
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  children.add(child);
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  const result = new Promise<string>((resolve) => {
    let out = "";
    child.stdout!.on("data", (d) => {
      out += String(d);
      if (out.includes("\n")) resolve(out.trim());
    });
    child.on("exit", () => resolve(out.trim()));
  });
  // `result` selesai begitu anak mencetak hasil; anak MASIH akan melepas lock-nya
  // sesudahnya. Tes yang menyentuh direktori lock wajib menunggu `exited` dulu
  // (akar kegagalan ENOENT yang dulu: pembersihan tes balapan dengan release anak).
  return { child, result, exited };
}

describe("lockfile: proses Node sungguhan", () => {
  it("readProcStart membaca waktu mulai proses ini; PID tak ada → null", () => {
    expect(readProcStart(process.pid)).toMatch(/^\d+$/);
    expect(readProcStart(2 ** 22 + 12345)).toBeNull();
  });

  it("empat proses bersamaan → tepat satu MENANG", { repeats: REPEATS, timeout: 20_000 + REPEATS * 2_000 }, async () => {
    const procs = Array.from({ length: 4 }, () => lockProcess(file, 1500));
    const results = await Promise.all(procs.map((p) => p.result));
    expect(results.filter((r) => r.startsWith("MENANG"))).toHaveLength(1);
    expect(results.filter((r) => r.startsWith("KALAH"))).toHaveLength(3);
    await Promise.all(procs.map((p) => p.exited));
  });

  it("pemilik di-SIGKILL (tanpa sempat melepas) → proses baru mengambil alih (pid-mati)", { repeats: REPEATS, timeout: 20_000 + REPEATS * 2_000 }, async () => {
    const first = lockProcess(file, 60_000);
    expect(await first.result).toBe("MENANG:-");
    const pid = first.child.pid!;
    expect((await readCurrentLock(file))?.info?.pid).toBe(pid);
    // Pemilik hidup → pendatang baru kalah.
    const blocked = lockProcess(file, 0);
    expect(await blocked.result).toBe("KALAH:-");
    await blocked.exited;
    first.child.kill("SIGKILL");
    await first.exited;
    const next = lockProcess(file, 0);
    expect(await next.result).toBe("MENANG:pid-mati");
    await next.exited;
  });

  it("PID di lockfile hidup tetapi milik proses lain (waktu mulai beda) → diambil alih", { repeats: REPEATS, timeout: 20_000 + REPEATS * 2_000 }, async () => {
    // Proses `sleep` sungguhan memakai PID itu; lockfile mencatat waktu mulai yang berbeda.
    const sleeper = spawn("sleep", ["30"]);
    try {
      const real = readProcStart(sleeper.pid!);
      expect(real, "waktu mulai sleep").toMatch(/^\d+$/);
      await writeFile(`${file}.1`, lockBody(sleeper.pid!, String(Number(real) + 1)), { mode: 0o600 });
      const next = lockProcess(file, 0);
      const got = await next.result;
      await next.exited;
      expect(got, JSON.stringify({ pid: sleeper.pid, real, files: await readdir(dir) })).toBe("MENANG:pid-dipakai-ulang");
      // Kontrol: dengan waktu mulai yang benar, lock dianggap hidup.
      for (const f of await readdir(dir)) await rm(path.join(dir, f), { force: true });
      await writeFile(`${file}.1`, lockBody(sleeper.pid!, real), { mode: 0o600 });
      const ctl = lockProcess(file, 0);
      const control = await ctl.result;
      await ctl.exited;
      expect(control, JSON.stringify({ pid: sleeper.pid, real, now: readProcStart(sleeper.pid!), files: await readdir(dir) })).toBe("KALAH:-");
    } finally {
      sleeper.kill("SIGKILL");
    }
  });
});

// ── ABA: proses yang macet di antara "baca generasi basi" dan "buat generasi berikutnya" ──
/**
 * Proses lock yang dikendalikan lewat file penanda (deterministik, tanpa tebak waktu):
 * - `spinPid`: saat menilai PID itu (setelah membaca generasi basi, SEBELUM membuat
 *   generasi berikutnya) proses mencetak SPIN lalu macet sampai file `go` ada.
 * - memegang lock sampai file `stop` ada, sambil mencatat holds() tiap 10 ms.
 */
function controlledProcess(lockFile: string, opts: { spinPid?: number; go?: string; stop: string }) {
  const script = `
    const m = await import(${JSON.stringify(lockJs)});
    const fs = await import("node:fs");
    const o = ${JSON.stringify(opts)};
    const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    // Batas keras: anak tidak pernah hidup lebih dari 60 dtk walau induknya mati.
    const t0 = Date.now();
    const expired = () => Date.now() - t0 > 60000;
    setTimeout(() => process.exit(3), 60000).unref();
    let deps = m.systemLockDeps();
    if (o.spinPid) {
      const real = deps.isAlive;
      deps = { ...deps, isAlive: (p) => {
        if (p === o.spinPid) { process.stdout.write("SPIN\\n"); while (!fs.existsSync(o.go)) { if (expired()) process.exit(3); nap(5); } }
        return real(p);
      } };
    }
    const l = m.createProcessLock(${JSON.stringify(lockFile)}, deps);
    const ok = await l.acquire();
    process.stdout.write(JSON.stringify({ acq: ok, why: l.lastTakeover() }) + "\\n");
    const holds = [];
    while (ok && !fs.existsSync(o.stop)) { holds.push(await l.holds()); await new Promise((r) => setTimeout(r, 10)); }
    if (ok) holds.push(await l.holds());
    process.stdout.write(JSON.stringify({ holds }) + "\\n");
    if (ok) await l.release();
    process.exit(0);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  children.add(child);
  const lines: string[] = [];
  const waiters: { test: (l: string) => boolean; resolve: (l: string) => void }[] = [];
  let buf = "";
  child.stdout!.on("data", (d) => {
    buf += String(d);
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      lines.push(line);
      for (const w of [...waiters]) {
        if (!w.test(line)) continue;
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(line);
      }
    }
  });
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  const waitFor = (test: (l: string) => boolean) =>
    new Promise<string>((resolve, reject) => {
      const hit = lines.find(test);
      if (hit) return resolve(hit);
      waiters.push({ test, resolve });
      child.on("exit", () => setTimeout(() => reject(new Error(`proses keluar sebelum baris yang ditunggu: ${lines.join(" | ")}`)), 50));
    });
  const acq = async () => JSON.parse(await waitFor((l) => l.startsWith('{"acq"'))) as { acq: boolean; why: string | null };
  const holds = async () => (JSON.parse(await waitFor((l) => l.startsWith('{"holds"'))) as { holds: boolean[] }).holds;
  return { child, exited, waitFor, acq, holds };
}

describe("lockfile: ABA (proses macet antara baca dan buat generasi)", () => {
  const DEAD = 2 ** 22 + 4242; // di atas pid_max Linux: tidak pernah hidup
  const touch = (p: string) => writeFile(p, "");

  it("varian release: B macet; A ambil alih lalu melepas; C mengambil; B bangun → B KALAH, C tidak pernah kehilangan lock", { repeats: REPEATS, timeout: 30_000 + REPEATS * 2_000 }, async () => {
    await writeFile(`${file}.1`, lockBody(DEAD, "1"), { mode: 0o600 });
    const go = path.join(dir, "go");
    const B = controlledProcess(file, { spinPid: DEAD, go, stop: path.join(dir, "stop-b") });
    await B.waitFor((l) => l === "SPIN"); // B sudah membaca gen 1 (basi) dan macet sebelum membuat gen 2
    const A = controlledProcess(file, { stop: path.join(dir, "stop-a") });
    expect(await A.acq()).toEqual({ acq: true, why: "pid-mati" });
    await touch(path.join(dir, "stop-a"));
    await A.exited; // A melepas dengan rapi
    const C = controlledProcess(file, { stop: path.join(dir, "stop-c") });
    expect((await C.acq()).acq).toBe(true);
    await touch(go); // B bangun dan mencoba membuat gen 2 dari bacaan usang
    expect(await B.acq()).toEqual({ acq: false, why: null });
    await touch(path.join(dir, "stop-b"));
    await touch(path.join(dir, "stop-c"));
    const holdsC = await C.holds();
    await Promise.all([B.exited, C.exited]);
    expect(holdsC.length).toBeGreaterThan(0);
    expect(holdsC.every(Boolean)).toBe(true);
    // Generasi tertinggi tidak pernah turun: tinggal satu tombstone di atas semua generasi lama.
    const left = await readdir(dir);
    expect(left.filter((f) => f.startsWith("ledger-push.lock."))).toHaveLength(1);
    expect((await readCurrentLock(file))?.dilepas).toBe(true);
  });

  it("varian kill: B macet; A ambil alih lalu di-SIGKILL; C ambil alih; B bangun → B KALAH", { repeats: REPEATS, timeout: 30_000 + REPEATS * 2_000 }, async () => {
    await writeFile(`${file}.1`, lockBody(DEAD, "1"), { mode: 0o600 });
    const go = path.join(dir, "go");
    const B = controlledProcess(file, { spinPid: DEAD, go, stop: path.join(dir, "stop-b") });
    await B.waitFor((l) => l === "SPIN");
    const A = controlledProcess(file, { stop: path.join(dir, "stop-a") });
    expect((await A.acq()).acq).toBe(true);
    A.child.kill("SIGKILL");
    await A.exited;
    const C = controlledProcess(file, { stop: path.join(dir, "stop-c") });
    expect(await C.acq()).toEqual({ acq: true, why: "pid-mati" });
    await touch(go);
    expect(await B.acq()).toEqual({ acq: false, why: null });
    await touch(path.join(dir, "stop-b"));
    await touch(path.join(dir, "stop-c"));
    const holdsC = await C.holds();
    await Promise.all([B.exited, C.exited]);
    expect(holdsC.every(Boolean)).toBe(true);
  });
});
