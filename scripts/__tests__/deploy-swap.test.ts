/**
 * Uji scripts/deploy-swap.sh terhadap repo dummy dan server Next palsu
 * (deploy-swap-shim/, fake-next.mjs). systemctl/journalctl/mv/git/curl diganti shim di
 * PATH: TIDAK ada systemd, service, atau port produksi yang disentuh.
 *
 * Invarian yang diuji setelah setiap kegagalan atau SIGKILL:
 *   - live valid  = HEAD live == cap rev di .next live, tree bersih, node_modules cocok lock;
 *   - slot valid  = $PREV/slot cocok dengan .next/BUILD_ID + cap rev di slot, rev ≠ live;
 *   - jujur       = laporan hanya bilang "live tidak diubah" bila rev dan inode .next memang sama;
 *   - bila live/slot belum valid, laporan WAJIB memuat langkah `recover`, dan `recover`
 *     memulihkan keduanya.
 *
 * T5: service = unit SISTEM `hermes-client` (bukan unit user root `hermes-pwa`); langkah manual C
 * membangun ulang lewat scripts/hc-siapkan.sh (build palsu fake-build.sh, bukan npm sebagai root);
 * build-dir wajib milik uid skrip dan tak bisa ditulis grup/lainnya (umask 022 di bawah).
 *
 * Env: DEPLOY_SWAP_SCRIPT (skrip lain, mis. versi lama untuk membuktikan tes gagal),
 * HC_TEST_PORT_BASE (bila di-set: 10 port berurutan; bawaan: port bebas acak per fixture), TMPDIR
 * (jangan tmpfs bila RAM sempit),
 * DEPLOY_SWAP_KEEP=1 (direktori uji beserta laporannya tidak dihapus).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCRIPT = process.env.DEPLOY_SWAP_SCRIPT || path.resolve(HERE, "..", "deploy-swap.sh");
const SHIM = path.join(HERE, "deploy-swap-shim");
/** HC_TEST_PORT_BASE di-set: 10 port berurutan (perilaku lama); bawaan: port bebas acak per fixture. */
const PORT_BASE = process.env.HC_TEST_PORT_BASE ? Number(process.env.HC_TEST_PORT_BASE) : null;
const GIT_ENV = {
  GIT_AUTHOR_NAME: "uji",
  GIT_AUTHOR_EMAIL: "uji@example.invalid",
  GIT_COMMITTER_NAME: "uji",
  GIT_COMMITTER_EMAIL: "uji@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

type Env = Record<string, string | undefined>;
// Berkas fixture harus 0644/0755 seperti hasil hc-siapkan.sh (deploy menolak yang bisa ditulis grup).
process.umask(0o022);

let portSeq = 0;

interface Fx {
  root: string;
  live: string;
  prev: string;
  report: string;
  state: string;
  port: number;
  revs: string[]; // revs[1..3]
  env: Env;
}

function sh(cmd: string, args: string[], opts: { cwd?: string; env?: Env } = {}): string {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...GIT_ENV, ...opts.env }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} gagal: ${r.stderr}`);
  return r.stdout.trim();
}
const git = (dir: string, ...args: string[]) => sh("/usr/bin/git", ["-C", dir, ...args]);
const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim() : null);
const ino = (p: string) => (existsSync(p) ? statSync(p).ino : null);

function makeBuild(dir: string, buildId: string, rev: string, stamp: string | null = rev): void {
  mkdirSync(path.join(dir, ".next", "static", buildId), { recursive: true });
  writeFileSync(path.join(dir, ".next", "BUILD_ID"), buildId);
  writeFileSync(path.join(dir, ".next", "static", buildId, "_buildManifest.js"), "self.__BUILD_MANIFEST={}");
  if (stamp !== null) writeFileSync(path.join(dir, ".next", "HC_SOURCE_REV"), `${stamp}\n`);
  mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules", "lock"), git(dir, "rev-parse", `${rev}:package-lock.json`));
  // Lockfile tersembunyi npm: sidik isi node_modules yang dicatat journal.
  writeFileSync(path.join(dir, "node_modules", ".package-lock.json"), `{"lock":"${git(dir, "rev-parse", `${rev}:package-lock.json`)}"}\n`);
}

function setup(): Fx {
  const tmp = process.env.TMPDIR || os.tmpdir();
  const root = mkdtempSync(path.join(tmp, "hc-ds-"));
  const origin = path.join(root, "origin");
  mkdirSync(path.join(origin, "public"), { recursive: true });
  sh("/usr/bin/git", ["init", "-q", "-b", "main", origin]);
  const commit = (lock: number, v: number) => {
    writeFileSync(path.join(origin, "package.json"), `{"name":"dummy"}\n`);
    writeFileSync(path.join(origin, "package-lock.json"), `{"lock":${lock}}\n`);
    writeFileSync(path.join(origin, "public", "v.txt"), `${v}\n`);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", `v${v}`);
    return git(origin, "rev-parse", "HEAD");
  };
  const revs = ["", commit(1, 1), commit(1, 2), commit(2, 3)];
  const live = path.join(root, "live");
  sh("/usr/bin/git", ["clone", "-q", origin, live]);
  git(live, "checkout", "-q", "--detach", revs[1]);
  makeBuild(live, "b1", revs[1]);
  const state = path.join(root, "state");
  mkdirSync(state);
  writeFileSync(path.join(root, "cgroup"), "0::/system.slice/hc-deploy-1.service\n");
  mkdirSync(path.join(root, "buildstate"));
  const me = os.userInfo();
  const port = PORT_BASE !== null ? PORT_BASE + (portSeq++ % 10) : freePort();
  const fx: Fx = {
    root,
    live,
    prev: path.join(root, "prev"),
    report: path.join(root, "report.log"),
    state,
    port,
    revs,
    env: {
      ...GIT_ENV,
      PATH: `${SHIM}:${process.env.PATH}`,
      HC_LIVE: live,
      HC_PREV: path.join(root, "prev"),
      HC_LOCK: path.join(root, "prev.lock"),
      // HC_SYSTEMD_SCOPE/HC_SERVICE tidak di-set: pemilihan otomatis (shim: unit sistem aktif).
      HC_PORT: String(port),
      HC_REPORT: path.join(root, "report.log"),
      HC_HEALTH_TRIES: "40",
      HC_HEALTH_INTERVAL: "0.15",
      HC_CGROUP_FILE: path.join(root, "cgroup"),
      // hc-siapkan.sh (langkah manual C): mirror = origin dummy, user build = user saat ini.
      HC_SRC_REPO: origin,
      HC_BUILD_STATE: path.join(root, "buildstate"),
      HC_BUILD_USER: me.username,
      HC_TEST_SAME_UID: "1",
      HC_OWNER: `${me.uid}:${me.gid}`,
      HC_INCOMING: path.join(root, "live.incoming"),
      HC_KARANTINA: path.join(root, "karantina"),
      HC_PGREP: path.join(HERE, "fake-pgrep.sh"),
      HC_TEST_STATE: state,
      HC_TEST_NODE: process.execPath,
      // server palsu keluar sendiri bila proses ini mati (tidak ada server yatim)
      HC_TEST_OWNER_PID: String(process.pid),
    },
  };
  // "Service" awal melayani live b1.
  sh(path.join(SHIM, "systemctl"), ["restart", "hermes-client"], { env: fx.env });
  waitServes(fx, "b1");
  rmSync(path.join(state, "restarts"));
  rmSync(path.join(state, "count.restart"));
  rmSync(path.join(state, "scopes"), { force: true });
  return fx;
}

function newBuild(fx: Fx, name: string, rev: string, buildId: string, stamp: string | null = rev): string {
  const dir = path.join(fx.root, name);
  sh("/usr/bin/git", ["clone", "-q", path.join(fx.root, "origin"), dir]);
  git(dir, "checkout", "-q", "--detach", rev);
  makeBuild(dir, buildId, rev, stamp);
  return dir;
}

interface Run {
  status: number | null;
  signal: NodeJS.Signals | null;
  out: string; // bagian laporan dari run ini
  stderr: string;
}

/**
 * Jalankan skrip TANPA memblokir event loop worker vitest (spawnSync yang lama memicu
 * "Timeout calling onTaskUpdate" saat mesin sibuk).
 */
async function run(fx: Fx, args: string[], env: Env = {}): Promise<Run> {
  const before = existsSync(fx.report) ? readFileSync(fx.report, "utf8").length : 0;
  // Penanda kill/fault dan penghitung per run.
  for (const f of readdirSync(fx.state)) if (f === "killed" || f.startsWith("count.") || f.startsWith("failed.")) rmSync(path.join(fx.state, f), { force: true });
  const r = await new Promise<{ status: number | null; signal: NodeJS.Signals | null; stderr: string }>((resolve, reject) => {
    const child = spawn("bash", [SCRIPT, ...args], { env: { ...process.env, ...fx.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 150_000);
    child.on("error", reject);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stderr });
    });
  });
  const report = existsSync(fx.report) ? readFileSync(fx.report, "utf8") : "";
  return { ...r, out: report.slice(before) };
}

function probe(fx: Fx, url: string): string {
  const r = spawnSync("/usr/bin/curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "2", `http://127.0.0.1:${fx.port}${url}`], { encoding: "utf8" });
  return r.stdout;
}
const serves = (fx: Fx, buildId: string) => probe(fx, `/_next/static/${buildId}/_buildManifest.js`) === "200";
function waitServes(fx: Fx, buildId: string): void {
  for (let i = 0; i < 100; i++) {
    if (serves(fx, buildId)) return;
    spawnSync("sleep", ["0.05"]);
  }
  throw new Error(`server tidak melayani ${buildId}`);
}
const restarts = (fx: Fx) => (read(path.join(fx.state, "restarts")) ?? "").split("\n").filter(Boolean).length;

function liveValid(fx: Fx): boolean {
  const head = git(fx.live, "rev-parse", "HEAD");
  const clean = git(fx.live, "status", "--porcelain", "--untracked-files=no") === "";
  const stamp = read(path.join(fx.live, ".next", "HC_SOURCE_REV"));
  const nm = read(path.join(fx.live, "node_modules", "lock"));
  return clean && stamp === head && nm === git(fx.live, "rev-parse", `${head}:package-lock.json`);
}

function slot(fx: Fx): { rev: string | null; buildId: string | null; nm: string | null } {
  const s = read(path.join(fx.prev, "slot"));
  const get = (k: string) => s?.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1] ?? null;
  // Format lama (sebelum jurnal v=2): $PREV/rev saja.
  return { rev: get("rev") ?? read(path.join(fx.prev, "rev")), buildId: get("build_id"), nm: get("nm") };
}

function slotValid(fx: Fx): boolean {
  const s = slot(fx);
  if (!s.rev) return false;
  const bid = read(path.join(fx.prev, ".next", "BUILD_ID"));
  if (!bid || (s.buildId !== null && s.buildId !== bid)) return false;
  if (read(path.join(fx.prev, ".next", "HC_SOURCE_REV")) !== s.rev) return false;
  if (s.rev === git(fx.live, "rev-parse", "HEAD")) return false;
  if (s.nm === "1" && read(path.join(fx.prev, "node_modules", "lock")) !== git(fx.live, "rev-parse", `${s.rev}:package-lock.json`)) return false;
  return true;
}

function snapshot(fx: Fx) {
  return { head: git(fx.live, "rev-parse", "HEAD"), next: ino(path.join(fx.live, ".next")), nm: ino(path.join(fx.live, "node_modules")) };
}

/** "live tidak diubah" di laporan hanya boleh bila memang benar. */
function expectHonest(fx: Fx, r: Run, before: ReturnType<typeof snapshot>): void {
  if (/live tidak diubah/.test(r.out)) expect(snapshot(fx)).toEqual(before);
}

function liveBuildId(fx: Fx): string {
  return read(path.join(fx.live, ".next", "BUILD_ID")) ?? "";
}

/** Setelah gagal/SIGKILL: valid langsung, atau laporan memuat `recover` dan recover memulihkan. */
async function expectValidOrRecoverable(fx: Fx, r: Run, opts: { slotExisted: boolean }): Promise<void> {
  const journal = existsSync(`${fx.prev}.journal`);
  const ok = liveValid(fx) && (!opts.slotExisted || slotValid(fx)) && !journal;
  if (!ok) {
    expect(r.out).toMatch(/deploy-swap\.sh recover/);
    // Selama transaksi tertunda, deploy/rollback lain ditolak tanpa mengubah apa pun.
    const s = snapshot(fx);
    const blocked = await run(fx, ["rollback"]);
    expect(blocked.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(s);
    const rec = await run(fx, ["recover"]);
    expect(rec.out).toMatch(/selesai: OK/);
    expect(rec.status).toBe(0);
  }
  expect(liveValid(fx)).toBe(true);
  if (opts.slotExisted) expect(slotValid(fx)).toBe(true);
  expect(existsSync(`${fx.prev}.journal`)).toBe(false);
  expect(existsSync(`${fx.prev}.staging`)).toBe(false);
  expect(serves(fx, liveBuildId(fx))).toBe(true);
}

/** Port TCP bebas dari kernel (bind 127.0.0.1:0 lalu tutup): tidak bertabrakan dengan proses lain. */
function freePort(): number {
  const r = spawnSync(
    process.execPath,
    ["-e", "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})"],
    { encoding: "utf8" }
  );
  const p = Number(r.stdout);
  if (!Number.isInteger(p) || p <= 0) throw new Error(`port bebas tidak didapat: ${r.stderr}`);
  return p;
}

/** Bunuh server palsu fixture beserta grup prosesnya (shim memakai setsid: pgid = pid). */
function killServerIn(stateDir: string): void {
  const pid = Number(read(path.join(stateDir, "server.pid")) ?? 0);
  if (!pid) return;
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      /* sudah mati */
    }
  }
}
function killServer(fx: Fx): void {
  killServerIn(fx.state);
}

let fx: Fx;
const roots: string[] = [];
beforeEach(() => {
  fx = setup();
  roots.push(fx.root);
});
afterEach(() => killServer(fx));
// Sapu semua fixture: juga bila sebuah tes gagal di tengah dan afterEach tidak menjangkau servernya.
const sapuServer = () => {
  for (const r of roots) killServerIn(path.join(r, "state"));
};
process.once("exit", sapuServer);
afterAll(() => {
  sapuServer();
  // DEPLOY_SWAP_KEEP=1: simpan direktori uji (laporan) untuk diperiksa.
  if (process.env.DEPLOY_SWAP_KEEP) console.log(`direktori uji disimpan: ${roots.join(" ")}`);
  else for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** Deploy rev2 (b2) yang sukses: live = rev2, slot = rev1/b1. */
async function deployRev2(): Promise<void> {
  const b = newBuild(fx, "build2", fx.revs[2], "b2");
  const r = await run(fx, ["deploy", b]);
  expect(r.out).toMatch(/selesai: OK/);
  expect(r.status).toBe(0);
}

describe("deploy-swap.sh: jalur normal", () => {
  it("deploy → rollback → rollback → deploy dengan node_modules beda", { timeout: 120_000 }, async () => {
    await deployRev2();
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
    expect(slot(fx).rev).toBe(fx.revs[1]);
    expect(slotValid(fx)).toBe(true);

    let r = await run(fx, ["rollback"]);
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[1]);
    expect(serves(fx, "b1")).toBe(true);
    expect(slotValid(fx)).toBe(true);
    expect(slot(fx).rev).toBe(fx.revs[2]);

    r = await run(fx, ["rollback"]);
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(serves(fx, "b2")).toBe(true);

    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    r = await run(fx, ["deploy", b3]);
    expect(r.status).toBe(0);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b3")).toBe(true);
    expect(slot(fx)).toMatchObject({ rev: fx.revs[2] });
    expect(slotValid(fx)).toBe(true);
    // Slot bisa dipakai: rollback ke rev2 (node_modules ikut ditukar balik).
    r = await run(fx, ["rollback"]);
    expect(r.status).toBe(0);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
  });
});

describe("A1: SIGKILL di setiap titik menyisakan live + slot valid, atau langkah recover yang bekerja", () => {
  const points = [
    "post:git-checkout:1",
    "pre:mv-exchange-next:1",
    "post:mv-exchange-next:1",
    "post:mv-exchange-nm:1",
    "pre:restart:1",
    "pre:curl:1",
    "post:restart:1",
    "post:mv-move-next:1",
    "post:mv-move-nm:1",
    "post:mv-rotate:1",
  ];
  for (const point of points) {
    it(point, { timeout: 150_000 }, async () => {
      await deployRev2();
      const b3 = newBuild(fx, "build3", fx.revs[3], "b3"); // lock beda → node_modules ikut ditukar
      const r = await run(fx, ["deploy", b3], { HC_TEST_KILL: point });
      await expectValidOrRecoverable(fx, r, { slotExisted: true });
      // Slot hasil akhir bisa langsung dipakai.
      const target = slot(fx).rev;
      const rb = await run(fx, ["rollback"]);
      expect(rb.status).toBe(0);
      expect(git(fx.live, "rev-parse", "HEAD")).toBe(target);
      expect(liveValid(fx)).toBe(true);
    });
  }
  it("SIGKILL di tengah rollback", { timeout: 150_000 }, async () => {
    await deployRev2();
    const r = await run(fx, ["rollback"], { HC_TEST_KILL: "post:git-checkout:1" });
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
  });
});

describe("A2/A3/A4: setiap langkah dicek, dan laporan jujur", () => {
  it("A2: memindah .next lama ke slot gagal → tidak dilaporkan OK; recover menyelesaikan slot", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_FAIL: "mv-move-next:1" });
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
  });

  it("A2: tukar node_modules gagal → .next ikut dikembalikan, live konsisten", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_FAIL: "mv-exchange-nm:1" });
    expect(r.status).not.toBe(0);
    expectHonest(fx, r, before);
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
  });

  it("A2: journal tidak bisa ditulis → berhenti sebelum mengubah live", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    mkdirSync(`${fx.prev}.journal.tmp`, { recursive: true }); // tulis journal gagal (EISDIR)
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
    expectHonest(fx, r, before);
  });

  it("A3: git status gagal (dubious ownership / disk penuh) di live → GAGAL tanpa perubahan", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_TEST_FAIL: "git-status:1" });
    expect(r.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
    expectHonest(fx, r, before);
  });

  it("A3: git status gagal di build-dir → GAGAL tanpa perubahan", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_TEST_FAIL: "git-status:2" });
    expect(r.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });

  it("A3: checkout 'sukses' tetapi HEAD tidak berubah → terdeteksi, live dikembalikan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_FAIL: "git-checkout-noop:1" });
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    expectHonest(fx, r, before);
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
  });

  it("A4: tukar gagal lalu pemulihan rev gagal → tidak boleh bilang 'live tidak diubah'", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_FAIL: "mv-exchange-next:1,git-checkout:2" });
    expect(r.status).not.toBe(0);
    expectHonest(fx, r, before);
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
  });

  it("A4: checkout gagal lalu tukar-balik gagal → laporan memuat keadaan nyata + langkah manual", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_FAIL: "git-checkout:1,mv-exchange-next:2" });
    expect(r.status).not.toBe(0);
    expectHonest(fx, r, before);
    expect(r.out).not.toMatch(/live tidak diubah/);
    expect(r.out).toMatch(/PEMULIHAN/);
    expect(r.out).toContain("mv -T --exchange");
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
  });
});

describe("A5: rollback memvalidasi slot", () => {
  const cases: Array<[string, () => void]> = [
    ["BUILD_ID slot tidak cocok", () => writeFileSync(path.join(fx.prev, ".next", "BUILD_ID"), "zzz")],
    ["BUILD_ID slot hilang", () => rmSync(path.join(fx.prev, ".next", "BUILD_ID"))],
    ["cap rev .next slot beda dengan rev slot", () => writeFileSync(path.join(fx.prev, ".next", "HC_SOURCE_REV"), `${fx.revs[3]}\n`)],
    ["rev slot bukan commit", () => {
      for (const f of ["slot", "rev"]) {
        const p = path.join(fx.prev, f);
        if (existsSync(p)) writeFileSync(p, readFileSync(p, "utf8").replace(fx.revs[1], "0".repeat(40)));
      }
    }],
  ];
  for (const [name, corrupt] of cases) {
    it(`${name} → ditolak, live tidak diubah`, { timeout: 150_000 }, async () => {
      await deployRev2();
      corrupt();
      const before = snapshot(fx);
      const n = restarts(fx);
      const r = await run(fx, ["rollback"]);
      expect(r.status).not.toBe(0);
      expect(r.out).toMatch(/slot/i);
      expect(snapshot(fx)).toEqual(before);
      expect(restarts(fx)).toBe(n);
      expect(serves(fx, "b2")).toBe(true);
    });
  }
});

describe("A6/A7/A9: penjagaan sebelum melakukan apa pun", () => {
  it("A6: laporan tidak bisa ditulis → berhenti tanpa melakukan apa pun", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_REPORT: path.join(fx.root, "tidak-ada", "x.log") });
    expect(r.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
    expect(existsSync(fx.prev)).toBe(false);
    expect(existsSync(path.join(fx.root, "build2", ".next"))).toBe(true);
  });

  it("A7: deploy ditolak selama proses lain memegang lock", { timeout: 150_000 }, async () => {
    const holder: ChildProcess = spawn("flock", [fx.env.HC_LOCK as string, "sleep", "60"], { stdio: "ignore" });
    try {
      // Tunggu sampai lock benar-benar dipegang.
      for (let i = 0; i < 100; i++) {
        if (spawnSync("flock", ["-n", fx.env.HC_LOCK as string, "true"]).status !== 0) break;
        await new Promise((res) => setTimeout(res, 20));
      }
      const before = snapshot(fx);
      const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
      const r = await run(fx, ["deploy", b2]);
      expect(r.status).not.toBe(0);
      expect(r.out).toMatch(/lock/i);
      expect(snapshot(fx)).toEqual(before);
      expect(restarts(fx)).toBe(0);
    } finally {
      holder.kill("SIGKILL");
    }
  });

  it("A9: dijalankan dari dalam cgroup hermes-client → ditolak", { timeout: 150_000 }, async () => {
    writeFileSync(path.join(fx.root, "cgroup"), "0::/system.slice/hermes-client.service\n");
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/cgroup/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });
});

describe("A8: health membuktikan build BARU yang melayani; cap rev build wajib cocok", () => {
  it("restart tidak mengganti proses (proses lama tetap 200) → GAGAL, live dikembalikan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_RESTART: "noop" });
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    expectHonest(fx, r, before);
    await expectValidOrRecoverable(fx, r, { slotExisted: true });
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(serves(fx, "b2")).toBe(true);
  });

  it("restart gagal → GAGAL, live dikembalikan dan dilayani lagi", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const r = await run(fx, ["deploy", b3], { HC_TEST_RESTART: "fail" });
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    // Restart kedua (setelah dikembalikan) memakai shim normal lagi? Tidak: env tetap "fail",
    // jadi laporan harus jujur bahwa service tidak sehat, dan recover/rollback manual diberikan.
    expect(liveValid(fx)).toBe(true);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
  });

  it("cap rev di build-dir/.next tidak cocok dengan HEAD build-dir → ditolak", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2", fx.revs[1]);
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/HC_SOURCE_REV/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });

  it("cap rev tidak ada → ditolak", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2", null);
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });
});

/** Isi direktori diganti tanpa mengganti inode direktorinya (seperti `next build` / `npm ci`). */
function refill(dir: string, files: Record<string, string>): void {
  for (const f of readdirSync(dir)) rmSync(path.join(dir, f), { recursive: true, force: true });
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), body);
  }
}

describe("W1: recover mengenali direktori lama dari inode DAN isi; rename sebelum git", () => {
  /** Deploy rev3 terbunuh setelah restart, sebelum verifikasi: live utuh di rev3/b3, journal swapping. */
  async function killedAfterRestart(): Promise<{ b3: string }> {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3"); // lock beda → node_modules ikut ditukar
    const r = await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:restart:1" });
    expect(r.signal ?? r.status).not.toBe(0);
    waitServes(fx, "b3");
    expect(existsSync(`${fx.prev}.journal`)).toBe(true);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
    expect(liveBuildId(fx)).toBe("b3");
    return { b3 };
  }

  /** recover ditolak tanpa menyentuh live; laporan jujur dan menawarkan pulih maju. */
  async function expectRecoverRefused(): Promise<void> {
    const before = snapshot(fx);
    const n = restarts(fx);
    const r = await run(fx, ["recover"]);
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    expect(r.out).not.toMatch(/dikembalikan ke .*terverifikasi/);
    expect(r.out).toMatch(/DIBATALKAN sebelum mengubah apa pun/);
    expect(r.out).toMatch(/recover --forward/);
    expect(snapshot(fx)).toEqual(before);
    expect(liveBuildId(fx)).toBe("b3");
    expect(liveValid(fx)).toBe(true);
    expect(restarts(fx)).toBe(n);
    expect(existsSync(`${fx.prev}.journal`)).toBe(true);
  }

  /**
   * recover --forward: tetap di rev3/b3, terverifikasi, journal dihapus; slot sesuai harapan.
   * slotRev null = .next lama tidak utuh dan slot lama (rev1, nm=0) tidak cocok dengan lock rev3:
   * rollback harus DITOLAK, bukan memasang rev1 di atas node_modules rev3.
   */
  async function expectForward(slotRev: string | null): Promise<void> {
    const r = await run(fx, ["recover", "--forward"]);
    expect(r.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
    expect(liveBuildId(fx)).toBe("b3");
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b3")).toBe(true);
    expect(existsSync(`${fx.prev}.journal`)).toBe(false);
    if (slotRev === null) {
      expect(r.out).toMatch(/slot rollback TIDAK dirotasi; tetap: slot rollback tidak ada\/tidak valid/);
      const before = snapshot(fx);
      const rb = await run(fx, ["rollback"]);
      expect(rb.status).not.toBe(0);
      expect(rb.out).toMatch(/package-lock\.json rev slot ≠ live/);
      expect(snapshot(fx)).toEqual(before);
      return;
    }
    expect(slot(fx).rev).toBe(slotRev);
    expect(slotValid(fx)).toBe(true);
    // Slot hasil akhir bisa dipakai.
    const rb = await run(fx, ["rollback"]);
    expect(rb.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(slotRev);
    expect(liveValid(fx)).toBe(true);
  }

  it("(a) isi build-dir/.next diganti build lain (inode tetap) → recover tidak menukar build asing masuk", { timeout: 150_000 }, async () => {
    const { b3 } = await killedAfterRestart();
    // `next build` di build-dir: .next lama (b2) yang menunggu dikembalikan kini berisi build lain.
    const nextIno = ino(path.join(b3, ".next"));
    refill(path.join(b3, ".next"), { BUILD_ID: "bX", "HC_SOURCE_REV": `${fx.revs[2]}\n`, "static/bX/_buildManifest.js": "x" });
    expect(ino(path.join(b3, ".next"))).toBe(nextIno);
    await expectRecoverRefused();
    await expectForward(null); // .next lama tidak utuh → slot lama (rev1) tidak dirotasi
  });

  it("(a) isi build-dir/node_modules diganti (npm ci, inode tetap) → recover ditolak", { timeout: 150_000 }, async () => {
    const { b3 } = await killedAfterRestart();
    refill(path.join(b3, "node_modules"), { lock: "lain", ".package-lock.json": '{"lock":"lain"}\n' });
    await expectRecoverRefused();
    await expectForward(null);
  });

  it("(b) build-dir dihapus sebelum recover → live (rev3 konsisten) tidak disentuh, git tidak dijalankan", { timeout: 150_000 }, async () => {
    const { b3 } = await killedAfterRestart();
    rmSync(b3, { recursive: true, force: true });
    await expectRecoverRefused();
    await expectForward(null);
  });

  it("recover --forward dengan .next lama utuh → slot dirotasi ke rev2", { timeout: 150_000 }, async () => {
    await killedAfterRestart();
    await expectForward(fx.revs[2]);
  });

  it("recover --forward ditolak bila live tidak utuh di rev baru", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    // Terbunuh setelah .next ditukar, SEBELUM node_modules ditukar (lock beda): live = .next b3 di
    // atas node_modules rev2 → bukan build baru yang utuh.
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-next:1" });
    const before = snapshot(fx);
    const r = await run(fx, ["recover", "--forward"]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/pulih maju ditolak tanpa mengubah apa pun/);
    expect(r.out).toMatch(/^JALAN PULIH: recover —/m); // .next/node_modules lama masih utuh di build-dir
    expect(snapshot(fx)).toEqual(before);
    expect(existsSync(`${fx.prev}.journal`)).toBe(true);
    // Jalur mundur tetap bekerja.
    const rec = await run(fx, ["recover"]);
    expect(rec.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
  });

  it("(c) disk penuh: git checkout -f gagal (ENOSPC) → .next/node_modules lama TETAP dikembalikan, journal dipertahankan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    // Restart tidak mengganti proses → verifikasi gagal → kembali; checkout kembali (ke-2) kena ENOSPC.
    const r = await run(fx, ["deploy", b3], { HC_TEST_RESTART: "noop", HC_TEST_FAIL: "git-checkout-enospc:2" });
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/selesai: OK/);
    expect(r.out).not.toMatch(/dikembalikan ke .*terverifikasi/);
    expect(r.out).toMatch(/PEMULIHAN/);
    // rename tidak butuh ruang disk: build lama sudah di tempatnya walau git gagal.
    expect(ino(path.join(fx.live, ".next"))).toBe(before.next);
    expect(ino(path.join(fx.live, "node_modules"))).toBe(before.nm);
    expect(liveBuildId(fx)).toBe("b2");
    expect(existsSync(`${fx.prev}.journal`)).toBe(true);
    // Disk dibebaskan → recover cukup mengulang git.
    const rec = await run(fx, ["recover"]);
    expect(rec.out).toMatch(/selesai: OK/);
    expect(rec.status).toBe(0);
    expect(snapshot(fx)).toEqual(before);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
    expect(slotValid(fx)).toBe(true);
  });

  it("journal rusak → laporan memuat keadaan nyata, bukan 'GAGAL sebelum langkah apa pun'", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-next:1" });
    writeFileSync(`${fx.prev}.journal`, "v=2\nmode=deploy\nsrc=bukan-path\n");
    const before = snapshot(fx);
    const r = await run(fx, ["recover"]);
    expect(r.status).not.toBe(0);
    expect(r.out).not.toMatch(/sebelum langkah apa pun/);
    expect(r.out).toMatch(/keadaan nyata/);
    expect(r.out).toMatch(/live HEAD +=/);
    expect(r.out).toMatch(/live \.next +=.*BUILD_ID b3/); // .next baru sudah di live, HEAD masih rev2
    expect(r.out).toMatch(/journal .* rusak/);
    expect(snapshot(fx)).toEqual(before);
  });

  it("laporan gagal ditulis (disk penuh, /dev/full) → ringkasan tetap keluar di stderr, deploy tidak terputus", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_REPORT: "/dev/full" });
    expect(r.stderr).toMatch(/laporan \/dev\/full gagal ditulis/);
    expect(r.stderr).toMatch(/=== selesai: OK/);
    // N4: ekor laporan (log [ledger-push]) juga tidak hilang.
    expect(r.stderr).toContain("[ledger-push] pemantau aktif (pemegang lock) [shim]");
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Temuan lanjutan PR #2 (N1–N5).
// ---------------------------------------------------------------------------------------------

const journalExists = () => existsSync(`${fx.prev}.journal`);

/** Baris "JALAN PULIH: …" terakhir di keluaran run. */
function printedPath(out: string): string | null {
  const all = [...out.matchAll(/^JALAN PULIH: (recover --forward|recover|manual C|tunggu)\b/gm)];
  return all.length ? all[all.length - 1][1] : null;
}

/** Jalankan perintah tercetak di laporan seperti operator: bash, PATH dengan shim. */
function bashLine(cmd: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("bash", ["-c", cmd], { env: { ...process.env, ...fx.env }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/**
 * Langkah manual C persis seperti tercetak. C1 = hc-siapkan.sh <rev> --ke <dir> (build palsu lewat
 * shim systemctl, karantina, periksa, clone milik "root"); tidak ada npm sebagai root. Mengembalikan
 * BUILD_ID hasil bangun ulang.
 */
function runManualC(out: string): string {
  const step = (n: number) => {
    const all = [...out.matchAll(new RegExp(`^ C${n}\\. (.*)$`, "gm"))];
    expect(all.length, `langkah C${n} tercetak`).toBeGreaterThan(0);
    return all[all.length - 1][1];
  };
  const c1 = step(1);
  const m = c1.match(/^\[ ! -e (\S+) \] && (\S+hc-siapkan\.sh) ([0-9a-f]{40}) --ke (\S+)$/);
  expect(m, `bentuk C1: ${c1}`).toBeTruthy();
  const [, dir, , rev, ke] = m!;
  expect(ke).toBe(dir);
  expect(path.dirname(dir)).toBe(path.dirname(fx.live)); // filesystem sama dengan live
  // T5: tidak ada npm/build sebagai root di langkah C mana pun.
  expect([...out.matchAll(/^ C\d\. .*$/gm)].map((x) => x[0]).join("\n")).not.toMatch(/\bnpm\b|next build/);
  let r = bashLine(c1);
  expect(r.status, `C1: ${r.stdout}${r.stderr}`).toBe(0);
  const bid = `b${rev.slice(0, 7)}`;
  r = bashLine(step(2));
  expect(r.status, `C2: ${r.stderr}`).toBe(0);
  expect(r.stdout.trim()).toBe(rev);
  for (const n of [3, 4, 5]) {
    r = bashLine(step(n));
    expect(r.status, `C${n}: ${r.stderr}`).toBe(0);
    if (n === 4) expect(r.stdout.trim()).toBe(""); // status --porcelain kosong
  }
  waitServes(fx, bid);
  r = bashLine(step(6));
  expect(r.stdout.trim()).toBe("200");
  for (const n of [7, 8]) {
    r = bashLine(step(n));
    expect(r.status, `C${n}: ${r.stderr}`).toBe(0);
  }
  expect(existsSync(dir)).toBe(false);
  return bid;
}

/**
 * Seperti operator: `recover`, lalu ikuti "JALAN PULIH" yang tercetak sampai live valid. Gagal bila
 * ada run gagal tanpa JALAN PULIH (jalan buntu) atau saran yang sama terulang setelah gagal.
 */
async function followPrintedPaths(): Promise<string[]> {
  const taken: string[] = [];
  let r = await run(fx, ["recover"]);
  taken.push("recover");
  for (let i = 0; i < 4 && !(r.status === 0 && /selesai: OK/.test(r.out)); i++) {
    const p = printedPath(r.out);
    expect(p, `run gagal tanpa JALAN PULIH (jalan buntu):\n${r.out}`).not.toBeNull();
    expect(p, `saran berulang tanpa kemajuan: ${taken.join(" → ")}`).not.toBe(taken[taken.length - 1]);
    taken.push(p!);
    if (p === "recover") r = await run(fx, ["recover"]);
    else if (p === "recover --forward") r = await run(fx, ["recover", "--forward"]);
    else if (p === "manual C") {
      runManualC(r.out);
      break;
    } else throw new Error(`saran tak terduga: ${p}`);
  }
  expect(journalExists()).toBe(false);
  expect(existsSync(`${fx.prev}.staging`)).toBe(false);
  expect(liveValid(fx)).toBe(true);
  expect(serves(fx, liveBuildId(fx))).toBe(true);
  return taken;
}

type Touch = "hapus" | "next" | "nm";
function touchDir(dir: string, how: Touch): void {
  if (how === "hapus") rmSync(dir, { recursive: true, force: true });
  else if (how === "next" && existsSync(path.join(dir, ".next"))) refill(path.join(dir, ".next"), { BUILD_ID: "bX", "static/bX/_buildManifest.js": "x" });
  else if (how === "nm" && existsSync(path.join(dir, "node_modules"))) refill(path.join(dir, "node_modules"), { lock: "lain", ".package-lock.json": '{"lock":"lain"}\n' });
}

describe("N1: SIGKILL di jendela tukar + build-dir disentuh → selalu ada JALAN PULIH yang bekerja", () => {
  const points = ["pre:mv-exchange-next:1", "post:mv-exchange-next:1", "post:mv-exchange-nm:1", "pre:git-checkout:1", "post:git-checkout:1", "post:restart:1"];
  const touches: Touch[] = ["hapus", "next", "nm"];
  for (const point of points) {
    for (const how of touches) {
      it(`deploy nm=1, ${point}, build-dir ${how}`, { timeout: 150_000 }, async () => {
        await deployRev2();
        const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
        await run(fx, ["deploy", b3], { HC_TEST_KILL: point });
        expect(journalExists()).toBe(true);
        touchDir(b3, how);
        const taken = await followPrintedPaths();
        // Rollback setelahnya: berhasil, atau ditolak tanpa mengubah apa pun (slot lama nm=0 tidak
        // cocok dengan lock rev3) — tidak pernah memasang build yang salah.
        const before = snapshot(fx);
        const rb = await run(fx, ["rollback"]);
        if (rb.status === 0) expect(liveValid(fx)).toBe(true);
        else expect(snapshot(fx)).toEqual(before);
        expect(taken.length).toBeLessThanOrEqual(3);
      });
    }
  }

  it("nm=0: post:mv-exchange-next:1, build-dir dihapus → recover --forward", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2"); // lock sama → node_modules tidak ditukar
    await run(fx, ["deploy", b2], { HC_TEST_KILL: "post:mv-exchange-next:1" });
    rmSync(b2, { recursive: true, force: true });
    expect(await followPrintedPaths()).toEqual(["recover", "recover --forward"]);
    expect(liveBuildId(fx)).toBe("b2");
  });

  for (const point of ["post:mv-exchange-next:1", "post:mv-exchange-nm:1"]) {
    it(`rollback nm=1, ${point}, slot ${"$PREV"} dihapus`, { timeout: 150_000 }, async () => {
      await deployRev2();
      const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
      expect((await run(fx, ["deploy", b3])).status).toBe(0); // slot = rev2 (nm=1)
      await run(fx, ["rollback"], { HC_TEST_KILL: point });
      expect(journalExists()).toBe(true);
      rmSync(fx.prev, { recursive: true, force: true });
      await followPrintedPaths();
    });
  }

  it("post:mv-exchange-nm (nm=1) + build-dir dihapus: recover --forward menyelesaikan git checkout", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    rmSync(b3, { recursive: true, force: true });
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]); // checkout belum jalan
    const before = snapshot(fx);
    const rec = await run(fx, ["recover"]);
    expect(rec.status).not.toBe(0);
    expect(snapshot(fx)).toEqual(before); // recover mundur tidak mengubah apa pun
    expect(printedPath(rec.out)).toBe("recover --forward");
    const fwd = await run(fx, ["recover", "--forward"]);
    expect(fwd.out).toMatch(/git checkout .* yang terputus akan diselesaikan/);
    expect(fwd.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(fwd.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b3")).toBe(true);
    expect(journalExists()).toBe(false);
  });

  it("recover --forward menolak menyelesaikan checkout bila HEAD bukan rev lama/baru", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    git(fx.live, "checkout", "-q", "--detach", fx.revs[1]); // ada yang mengubah repo di luar skrip
    const before = snapshot(fx);
    const r = await run(fx, ["recover", "--forward"]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/bukan .* maupun/);
    expect(r.out).toMatch(/pulih maju ditolak tanpa mengubah apa pun/);
    expect(printedPath(r.out)).not.toBeNull();
    expect(snapshot(fx)).toEqual(before);
  });
});

describe("N2: sidik node_modules \"-\" (tanpa .package-lock.json) ditolak", () => {
  it("node_modules live tanpa .package-lock.json → deploy ditolak tanpa perubahan", { timeout: 150_000 }, async () => {
    rmSync(path.join(fx.live, "node_modules", ".package-lock.json"));
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/node_modules\/\.package-lock\.json tidak ada.*sidik "-"/);
    expect(r.out).toMatch(/GAGAL sebelum langkah apa pun/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
    expect(journalExists()).toBe(false);
  });

  it("node_modules build-dir tanpa .package-lock.json dan ikut ditukar (lock beda) → ditolak", { timeout: 150_000 }, async () => {
    await deployRev2();
    const before = snapshot(fx);
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    rmSync(path.join(b3, "node_modules", ".package-lock.json"));
    const n = restarts(fx);
    const r = await run(fx, ["deploy", b3]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/npm ci belum selesai\?.*sidik "-"/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(n);
  });

  it("node_modules build-dir tanpa .package-lock.json tetapi TIDAK ditukar (lock sama) → deploy tetap jalan", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    rmSync(path.join(b2, "node_modules", ".package-lock.json"));
    const r = await run(fx, ["deploy", b2]);
    expect(r.out).toMatch(/selesai: OK/);
    expect(r.status).toBe(0);
  });

  it("slot nm=1 tanpa .package-lock.json → rollback ditolak tanpa perubahan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    expect((await run(fx, ["deploy", b3])).status).toBe(0);
    expect(slot(fx).nm).toBe("1");
    rmSync(path.join(fx.prev, "node_modules", ".package-lock.json"));
    const before = snapshot(fx);
    const n = restarts(fx);
    const r = await run(fx, ["rollback"]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/isi node_modules slot tidak bisa dikenali/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(n);
  });
});

describe("Kompatibel dengan produksi: slot tanpa cap rev (nm=1) dan journal v=2 yang sudah ada", () => {
  it("slot seperti /opt/hermes-client.prev saat ini (rev/build_id/nm=1, .next tanpa HC_SOURCE_REV) → rollback jalan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    expect((await run(fx, ["deploy", b3])).status).toBe(0);
    rmSync(path.join(fx.prev, ".next", "HC_SOURCE_REV")); // build sebelum cap diperkenalkan
    writeFileSync(path.join(fx.prev, "slot"), `rev=${fx.revs[2]}\nbuild_id=b2\nnm=1\n`);
    const r = await run(fx, ["rollback"]);
    expect(r.out).toMatch(/selesai: OK/);
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(serves(fx, "b2")).toBe(true);
    expect(read(path.join(fx.live, "node_modules", "lock"))).toBe(git(fx.live, "rev-parse", `${fx.revs[2]}:package-lock.json`));
  });

  it("journal v=2 hasil tulisan versi sebelumnya (tanpa komentar) → recover memulihkan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    const oldNext = ino(path.join(fx.live, ".next"));
    const oldNm = ino(path.join(fx.live, "node_modules"));
    const sig = (d: string) => spawnSync("sha256sum", [path.join(d, "node_modules", ".package-lock.json")], { encoding: "utf8" }).stdout.split(" ")[0];
    const fromSig = sig(fx.live);
    const toSig = sig(b3);
    const newNext = ino(path.join(b3, ".next"));
    const newNm = ino(path.join(b3, "node_modules"));
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    // Persis format jwrite jurnal v=2 (produksi), tanpa baris komentar.
    writeFileSync(
      `${fx.prev}.journal`,
      `v=2\nmode=deploy\nsrc=${b3}\nfrom_rev=${fx.revs[2]}\nto_rev=${fx.revs[3]}\nfrom_build=b2\nto_build=b3\nswap_nm=1\n` +
        `live_next_ino=${oldNext}\nsrc_next_ino=${newNext}\nlive_nm_ino=${oldNm}\nsrc_nm_ino=${newNm}\nfrom_nm_sig=${fromSig}\nto_nm_sig=${toSig}\n` +
        `phase=swapping\nrestarted=0\n`,
    );
    const r = await run(fx, ["recover"]);
    expect(r.out).toMatch(/selesai: OK/);
    expect(r.status).toBe(0);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, "b2")).toBe(true);
    expect(slotValid(fx)).toBe(true);
  });
});

describe("N4: ekor laporan (ledgerPush + log [ledger-push]) juga ke stderr", () => {
  it("deploy OK → baris [ledger-push] di laporan DAN stderr (journal unit)", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).toBe(0);
    for (const s of [r.out, r.stderr]) {
      expect(s).toContain("[ledger-push] pemantau aktif (pemegang lock) [shim]");
      expect(s).toMatch(/ledgerPush=down/);
      expect(s).not.toContain("baris lain yang tidak relevan");
    }
  });

  it("journalctl gagal → dilaporkan, bukan ditelan; deploy tetap OK", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_TEST_FAIL: "journalctl:1" });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/journalctl gagal \(exit 1\): Failed to search journal/);
    expect(r.stderr).toMatch(/journalctl gagal \(exit 1\)/);
  });
});

describe("N5: index.lock sisa dan pemeriksaan proses git dibatasi ke repo live", () => {
  /** Proses `git` yang hidup (menunggu stdin) dengan cwd = dir. */
  function gitIn(dir: string): ChildProcess {
    return spawn("/usr/bin/git", ["-C", dir, "hash-object", "--stdin"], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, ...GIT_ENV } });
  }
  const lock = () => path.join(fx.live, ".git", "index.lock");

  it("recover --forward menghapus index.lock sisa; deploy/rollback berikutnya jalan", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:restart:1" });
    writeFileSync(lock(), ""); // git yang terputus
    const r = await run(fx, ["recover", "--forward"]);
    expect(r.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(r.out).toMatch(/menghapus .*index\.lock sisa/);
    expect(existsSync(lock())).toBe(false);
    const rb = await run(fx, ["rollback"]);
    expect(rb.out).toMatch(/selesai: OK/);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
  });

  it("proses git di repo LAIN tidak menghalangi recover membersihkan index.lock live", { timeout: 150_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:git-checkout:1" });
    writeFileSync(lock(), "");
    const other = gitIn(path.join(fx.root, "origin"));
    try {
      await new Promise((res) => setTimeout(res, 200));
      expect(spawnSync("pgrep", ["-x", "git"]).status).toBe(0); // dulu: pgrep global → ditolak
      const r = await run(fx, ["recover"]);
      expect(r.out).toMatch(/selesai: OK/);
      expect(r.status).toBe(0);
      expect(existsSync(lock())).toBe(false);
      expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
      expect(liveValid(fx)).toBe(true);
    } finally {
      other.kill("SIGKILL");
    }
  });

  for (const mode of ["recover", "recover --forward"]) {
    it(`proses git yang bekerja DI repo live → ${mode} tidak menyentuh index.lock (JALAN PULIH: tunggu)`, { timeout: 150_000 }, async () => {
      await deployRev2();
      const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
      await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:restart:1" });
      writeFileSync(lock(), "");
      const busy = gitIn(fx.live);
      try {
        await new Promise((res) => setTimeout(res, 200));
        const before = snapshot(fx);
        const n = restarts(fx);
        const r = await run(fx, mode.split(" "));
        expect(r.status).not.toBe(0);
        expect(r.out).toMatch(/proses git masih bekerja di/);
        expect(printedPath(r.out)).toBe("tunggu");
        expect(existsSync(lock())).toBe(true);
        expect(snapshot(fx)).toEqual(before);
        expect(restarts(fx)).toBe(n);
      } finally {
        busy.kill("SIGKILL");
      }
      await new Promise((res) => setTimeout(res, 200));
      const r = await run(fx, mode.split(" "));
      expect(r.out).toMatch(/selesai: OK/);
      expect(existsSync(lock())).toBe(false);
      expect(liveValid(fx)).toBe(true);
    });
  }
});

describe("Backlog PR #4 (temuan reviewer): forward gagal, edit ter-track, pgrep, C3, restart", () => {
  const journalText = () => read(`${fx.prev}.journal`) ?? "";

  /** Deploy rev3 yang build-nya rusak saat runtime (manifest tidak ada), terbunuh sebelum restart. */
  async function brokenB3Killed(): Promise<string> {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    rmSync(path.join(b3, ".next", "static", "b3", "_buildManifest.js"));
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    expect(journalExists()).toBe(true);
    return b3;
  }

  it("1: recover --forward gagal (build-dir dihapus) → JALAN PULIH: manual C + fwd_failed; tidak berputar ke forward", { timeout: 300_000 }, async () => {
    const b3 = await brokenB3Killed();
    rmSync(b3, { recursive: true, force: true });
    const r1 = await run(fx, ["recover"]);
    expect(printedPath(r1.out)).toBe("recover --forward");
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.status).not.toBe(0);
    expect(printedPath(f.out)).toBe("manual C"); // dulu: tanpa JALAN PULIH sama sekali
    expect(f.out).toMatch(/^ C1\. /m);
    expect(journalText()).toMatch(/^fwd_failed=b3$/m);
    expect(journalText()).toMatch(/^v=2$/m);
    // recover berikutnya tidak lagi menyarankan forward
    const r2 = await run(fx, ["recover"]);
    expect(printedPath(r2.out)).toBe("manual C");
    expect(r2.out).toMatch(/fwd_failed/);
    runManualC(r2.out);
    expect(journalExists()).toBe(false);
    expect(liveValid(fx)).toBe(true);
    expect(serves(fx, liveBuildId(fx))).toBe(true);
  });

  it("1: alur operator penuh setelah build baru rusak: recover → recover --forward → manual C", { timeout: 300_000 }, async () => {
    const b3 = await brokenB3Killed();
    rmSync(b3, { recursive: true, force: true });
    expect(await followPrintedPaths()).toEqual(["recover", "recover --forward", "manual C"]);
  });

  it("1: forward gagal dengan .next lama UTUH → JALAN PULIH: recover, dan recover memulihkan", { timeout: 300_000 }, async () => {
    await brokenB3Killed();
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.status).not.toBe(0);
    expect(printedPath(f.out)).toBe("recover");
    expect(journalText()).toMatch(/^fwd_failed=b3$/m);
    const r = await run(fx, ["recover"]);
    expect(r.out).toMatch(/selesai: OK/);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(serves(fx, "b2")).toBe(true);
  });

  it("1: journal dengan fwd_failed (v=2) tetap bisa dipulihkan maju bila service sudah diperbaiki", { timeout: 300_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    await run(fx, ["recover", "--forward"], { HC_TEST_RESTART: "fail" });
    expect(journalText()).toMatch(/^fwd_failed=b3$/m);
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.out).toMatch(/sudah pernah gagal/);
    expect(f.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
    expect(liveValid(fx)).toBe(true);
  });

  it("2: edit ter-track operator di live → recover --forward menolak checkout -f; edit utuh", { timeout: 300_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    rmSync(b3, { recursive: true, force: true });
    const v = path.join(fx.live, "public", "v.txt");
    writeFileSync(v, "EDIT-OPERATOR\n");
    const r0 = await run(fx, ["recover"]);
    expect(printedPath(r0.out)).toBe("recover --forward");
    expect(r0.out).toMatch(/SETELAH edit ter-track/);
    const n = restarts(fx);
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.status).not.toBe(0);
    expect(f.out).toMatch(/edit ter-track yang bukan isi .* public\/v\.txt/);
    expect(readFileSync(v, "utf8")).toBe("EDIT-OPERATOR\n");
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[2]);
    expect(restarts(fx)).toBe(n);
    expect(journalExists()).toBe(true);
    // Operator menyimpan/membuang edit seperti tercetak, lalu forward jalan.
    git(fx.live, "checkout", "--", ".");
    const ok = await run(fx, ["recover", "--forward"]);
    expect(ok.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(liveValid(fx)).toBe(true);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
  });

  it("2: sisa checkout terputus (berkas = isi rev baru) tetap diselesaikan recover --forward", { timeout: 300_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:mv-exchange-nm:1" });
    rmSync(b3, { recursive: true, force: true });
    writeFileSync(path.join(fx.live, "public", "v.txt"), "3\n"); // checkout setengah jalan
    writeFileSync(path.join(fx.live, "package-lock.json"), `{"lock":2}\n`);
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[3]);
    expect(liveValid(fx)).toBe(true);
  });

  it("3: pgrep gagal (exit 3) → dianggap sibuk: index.lock tidak disentuh (JALAN PULIH: tunggu)", { timeout: 300_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:restart:1" });
    const lockf = path.join(fx.live, ".git", "index.lock");
    writeFileSync(lockf, "");
    const shim = path.join(fx.root, "pgrep-rusak");
    mkdirSync(shim);
    writeFileSync(path.join(shim, "pgrep"), "#!/bin/sh\necho 'pgrep: gagal (disengaja)' >&2\nexit 3\n", { mode: 0o755 });
    for (const mode of ["recover", "recover --forward"]) {
      const before = snapshot(fx);
      const r = await run(fx, mode.split(" "), { PATH: `${shim}:${fx.env.PATH}` });
      expect(r.status).not.toBe(0);
      expect(printedPath(r.out)).toBe("tunggu");
      expect(existsSync(lockf)).toBe(true);
      expect(snapshot(fx)).toEqual(before);
    }
    const r = await run(fx, ["recover", "--forward"]); // pgrep normal (exit 1 = tidak ada git) → jalan
    expect(r.out).toMatch(/selesai: OK/);
    expect(existsSync(lockf)).toBe(false);
  });

  it("4: langkah C3 menolak build yang bukan rev lama / node_modules tidak lengkap; live tidak disentuh", { timeout: 300_000 }, async () => {
    const b3 = await brokenB3Killed();
    rmSync(b3, { recursive: true, force: true });
    await run(fx, ["recover", "--forward"]);
    const r = await run(fx, ["recover"]);
    expect(printedPath(r.out)).toBe("manual C");
    const step = (n: number) => [...r.out.matchAll(new RegExp(`^ C${n}\\. (.*)$`, "gm"))].pop()![1];
    const c1 = step(1);
    const dir = c1.match(/--ke (\S+)$/)![1];
    expect(bashLine(c1).status).toBe(0);
    const liveNext = ino(path.join(fx.live, ".next"));
    const liveNm = ino(path.join(fx.live, "node_modules"));
    // (a) dibangun dari rev yang salah (cap rev3 ≠ rev lama rev2)
    makeBuild(dir, "bW", fx.revs[3]);
    expect(bashLine(step(3)).status).not.toBe(0);
    expect(ino(path.join(fx.live, ".next"))).toBe(liveNext);
    // (b) rev benar tetapi node_modules belum lengkap (npm ci terputus)
    rmSync(path.join(dir, ".next"), { recursive: true, force: true });
    makeBuild(dir, "bR", fx.revs[2]);
    rmSync(path.join(dir, "node_modules", ".package-lock.json"));
    expect(bashLine(step(3)).status).not.toBe(0);
    expect(ino(path.join(fx.live, ".next"))).toBe(liveNext);
    expect(ino(path.join(fx.live, "node_modules"))).toBe(liveNm);
    // langkah C lengkap dari awal tetap bekerja
    rmSync(dir, { recursive: true, force: true });
    runManualC(r.out);
    expect(liveValid(fx)).toBe(true);
  });

  it("5: journal restarted=0 → recover --forward selalu restart walau proses lama menjawab manifest baru", { timeout: 300_000 }, async () => {
    await deployRev2();
    // "Service" yang membaca manifest dari disk per request (proses lama ikut menjawab build baru).
    sh(path.join(SHIM, "systemctl"), ["restart", "hermes-client"], { env: { ...fx.env, HC_TEST_FAKE_DYNAMIC: "1" } });
    waitServes(fx, "b2");
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:git-checkout:1" });
    expect(journalText()).toMatch(/^restarted=0$/m);
    expect(serves(fx, "b3")).toBe(true); // proses LAMA menjawab manifest b3 dari disk
    const n = restarts(fx);
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.out).toMatch(/selesai: OK \(pemulihan maju/);
    expect(f.out).not.toMatch(/tidak di-restart/);
    expect(restarts(fx)).toBe(n + 1);
    expect(read(path.join(fx.state, "restarts"))!.split("\n").pop()).toMatch(/ b3$/);
  });

  it("5: journal restarted=1 dan build baru sudah melayani → tidak di-restart (perilaku lama tetap)", { timeout: 300_000 }, async () => {
    await deployRev2();
    const b3 = newBuild(fx, "build3", fx.revs[3], "b3");
    await run(fx, ["deploy", b3], { HC_TEST_KILL: "post:restart:1" });
    expect(journalText()).toMatch(/^restarted=1$/m);
    waitServes(fx, "b3");
    const n = restarts(fx);
    const f = await run(fx, ["recover", "--forward"]);
    expect(f.out).toMatch(/tidak di-restart/);
    expect(restarts(fx)).toBe(n);
  });
});

describe("T5: build-dir milik root saja; alur hc-siapkan → deploy", () => {
  it("berkas di .next build-dir bisa ditulis grup → ditolak sebelum mengubah apa pun", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    chmodSync(path.join(b2, ".next", "BUILD_ID"), 0o664);
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/bisa ditulis grup\/lainnya: .*\.next\/BUILD_ID/);
    expect(r.out).toMatch(/GAGAL sebelum langkah apa pun yang mengubah live/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });

  it("build-dir bukan milik uid skrip (mis. direktori hermes-build langsung) → ditolak", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_EXPECT_UID: "999999" });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/bukan milik uid 999999 \(T5: siapkan build-dir dengan hc-siapkan\.sh/);
    expect(snapshot(fx)).toEqual(before);
    expect(restarts(fx)).toBe(0);
  });

  it("hc-siapkan <rev> lalu deploy <incoming> → build baru melayani, rollback tetap bekerja", { timeout: 300_000 }, async () => {
    const rev = fx.revs[3];
    const sp = spawnSync("bash", [path.join(HERE, "..", "hc-siapkan.sh"), rev], { env: { ...process.env, ...fx.env }, encoding: "utf8" });
    expect(sp.status, `${sp.stdout}${sp.stderr}`).toBe(0);
    const incoming = fx.env.HC_INCOMING!;
    const bid = `b${rev.slice(0, 7)}`;
    const r = await run(fx, ["deploy", incoming]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/selesai: OK/);
    expect(liveValid(fx)).toBe(true);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(rev);
    expect(serves(fx, bid)).toBe(true);
    expect(slotValid(fx)).toBe(true);
    const rb = await run(fx, ["rollback"]);
    expect(rb.out).toMatch(/selesai: OK/);
    expect(git(fx.live, "rev-parse", "HEAD")).toBe(fx.revs[1]);
    expect(serves(fx, "b1")).toBe(true);
  });
});

describe("T5 S1: kepemilikan build-dir dicek SEBELUM git pertama di build-dir", () => {
  it("core.fsmonitor di .git/config build-dir milik uid lain tidak pernah dijalankan", { timeout: 150_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const marker = path.join(fx.root, "fsmonitor-jalan");
    git(b2, "config", "core.fsmonitor", `touch ${marker}; false`);
    const r = await run(fx, ["deploy", b2], { HC_EXPECT_UID: "999999" });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/bukan milik uid 999999/);
    expect(existsSync(marker)).toBe(false);
    expect(snapshot(fx)).toEqual(before);
  });

  it("build-dir sendiri bisa ditulis grup → ditolak", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    chmodSync(b2, 0o775);
    const r = await run(fx, ["deploy", b2]);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/build2 bisa ditulis grup\/lainnya/);
    expect(restarts(fx)).toBe(0);
  });
});

describe("T5 S3: unit service lama (user root hermes-pwa) tetap didukung sampai cutover", () => {
  const scopes = () => (read(path.join(fx.state, "scopes")) ?? "").split("\n").filter(Boolean);

  it("hanya unit user lama aktif (pra-cutover) → deploy me-restart `systemctl --user … hermes-pwa`", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const env = { HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "active" };
    const r = await run(fx, ["deploy", b2], env);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/unit service: systemctl --user … hermes-pwa/);
    expect(scopes()).toEqual(["user hermes-pwa"]);
    expect(serves(fx, "b2")).toBe(true);
    // langkah pemulihan manual yang tercetak memakai unit lama
    expect(r.out).not.toMatch(/systemctl restart hermes-client/);
  });

  it("unit sistem sudah terpasang tetapi belum aktif (masa transisi) + unit lama aktif → unit lama", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_TEST_SYS_UNIT: "disabled", HC_TEST_USER_UNIT: "active" });
    expect(r.status, r.out).toBe(0);
    expect(scopes()).toEqual(["user hermes-pwa"]);
  });

  it("setelah cutover (sistem aktif, lama dimatikan) → unit sistem", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_TEST_SYS_UNIT: "active", HC_TEST_USER_UNIT: "disabled" });
    expect(r.status, r.out).toBe(0);
    expect(scopes()).toEqual(["system hermes-client"]);
  });

  it("ambigu (keduanya aktif / keduanya mati+enabled) atau unit eksplisit tak ter-load → ditolak SEBELUM menukar", { timeout: 300_000 }, async () => {
    const before = snapshot(fx);
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    for (const [env, why] of [
      [{ HC_TEST_SYS_UNIT: "active", HC_TEST_USER_UNIT: "active" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "enabled", HC_TEST_USER_UNIT: "enabled" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "absent" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "disabled", HC_TEST_USER_UNIT: "static" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "disabled", HC_TEST_USER_UNIT: "indirect" }, /tidak bisa dipilih otomatis/],
      // query gagal (user manager root mati) ≠ not-found: TIDAK memilih unit sistem yang disabled (pra-cutover)
      [{ HC_TEST_SYS_UNIT: "disabled", HC_TEST_USER_UNIT: "galat" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "galat", HC_TEST_USER_UNIT: "static" }, /tidak bisa dipilih otomatis/],
      [{ HC_TEST_SYS_UNIT: "galat", HC_TEST_USER_UNIT: "galat" }, /tidak bisa dipilih otomatis/],
      [{ HC_SERVICE: "hermes-pwa", HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "active" }, /HC_SERVICE butuh HC_SYSTEMD_SCOPE/],
      [{ HC_SYSTEMD_SCOPE: "system", HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "active" }, /hermes-client \(systemctl\) tidak ter-load/],
      [{ HC_SYSTEMD_SCOPE: "lain" }, /HC_SYSTEMD_SCOPE harus/],
    ] as [Record<string, string>, RegExp][]) {
      const r = await run(fx, ["deploy", b2], env);
      expect(r.status, JSON.stringify(env)).not.toBe(0);
      expect(r.out).toMatch(why);
      expect(r.out).toMatch(/GAGAL sebelum langkah apa pun yang mengubah live/);
      expect(snapshot(fx)).toEqual(before);
      expect(restarts(fx)).toBe(0);
    }
  });

  it("rollback darurat: service mati, unit lama static (tidak enabled), unit sistem belum ada → unit lama", { timeout: 300_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    expect((await run(fx, ["deploy", b2], { HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "active" })).status).toBe(0);
    const r = await run(fx, ["rollback"], { HC_TEST_SYS_UNIT: "absent", HC_TEST_USER_UNIT: "static" });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/unit service: systemctl --user … hermes-pwa/);
    expect(scopes()).toEqual(["user hermes-pwa", "user hermes-pwa"]);
    expect(serves(fx, "b1")).toBe(true);
  });

  it("satu sisi masked (eksplisit) → sisi lain yang ter-load dipilih, simetris", { timeout: 300_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    let r = await run(fx, ["deploy", b2], { HC_TEST_SYS_UNIT: "masked", HC_TEST_USER_UNIT: "linked" });
    expect(r.status, r.out).toBe(0);
    expect(scopes()).toEqual(["user hermes-pwa"]);
    r = await run(fx, ["rollback"], { HC_TEST_SYS_UNIT: "disabled", HC_TEST_USER_UNIT: "masked" });
    expect(r.status, r.out).toBe(0);
    expect(scopes()).toEqual(["user hermes-pwa", "system hermes-client"]);
  });

  it("eksplisit HC_SYSTEMD_SCOPE=user walau keduanya aktif", { timeout: 150_000 }, async () => {
    const b2 = newBuild(fx, "build2", fx.revs[2], "b2");
    const r = await run(fx, ["deploy", b2], { HC_SYSTEMD_SCOPE: "user", HC_TEST_SYS_UNIT: "active", HC_TEST_USER_UNIT: "active" });
    expect(r.status, r.out).toBe(0);
    expect(scopes()).toEqual(["user hermes-pwa"]);
  });
});

describe("teardown: server palsu tidak pernah bocor", () => {
  it("server keluar sendiri setelah proses pemiliknya mati (vitest dihentikan paksa)", { timeout: 30_000 }, async () => {
    const live = path.join(fx.root, "live");
    const pemilik = spawn("sleep", ["0.5"]);
    const server = spawn(process.execPath, [path.join(HERE, "fake-next.mjs"), live, String(freePort())], {
      env: { ...process.env, HC_TEST_OWNER_PID: String(pemilik.pid) },
      stdio: "ignore",
      detached: true,
    });
    const hidup = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(hidup(server.pid!)).toBe(true);
    const t0 = Date.now();
    while (hidup(server.pid!) && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 200));
    const mati = !hidup(server.pid!);
    if (!mati) process.kill(-server.pid!, "SIGKILL");
    expect(mati).toBe(true);
  });
});
