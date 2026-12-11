/**
 * Uji scripts/hc-siapkan.sh (T5: langkah root antara build hermes-build dan deploy-swap) terhadap
 * mirror dummy dan build palsu (fake-build.sh lewat shim systemctl). Tidak ada systemd, root, atau
 * direktori produksi yang disentuh: "root" = user saat ini (HC_OWNER), "hermes-build" = user yang
 * sama (HC_TEST_SAME_UID), pgrep = fake-pgrep.sh.
 *
 * Invarian: pohon build yang ditolak TIDAK pernah sampai ke direktori tujuan; yang diterima
 * dimiliki HC_OWNER, tak bisa ditulis grup/lainnya, dan tujuan = clone bersih di rev itu.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(new URL(import.meta.url).pathname);

/**
 * Bisakah lingkungan ini membuat berkas setuid? Di dalam unit build hermes-client-build@ (pengerasan
 * RestrictSUIDSGID/NoNewPrivileges) chmod u+s ditolak EPERM, jadi fixture "setuid" tak bisa dibuat:
 * pengerasan itulah yang diinginkan. Di CI GitHub dan mesin biasa probe berhasil dan tesnya berjalan.
 */
function setuidBisaDibuat(): boolean {
  const d = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-suid-"));
  try {
    const f = path.join(d, "probe");
    writeFileSync(f, "");
    try {
      chmodSync(f, 0o4755);
    } catch (e) {
      // Hanya EPERM (pengerasan unit) yang berarti "tidak bisa"; galat lain = galat sungguhan.
      if ((e as NodeJS.ErrnoException).code === "EPERM") return false;
      throw e;
    }
    return (statSync(f).mode & 0o4000) !== 0;
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
const SETUID_OK = setuidBisaDibuat();
if (!SETUID_OK && process.env.GITHUB_ACTIONS) {
  // Di CI GitHub tes setuid WAJIB berjalan; skip diam-diam di sana menutupi regresi.
  throw new Error("probe setuid gagal di GitHub Actions: tes setuid tidak boleh dilewati di CI");
}
const SCRIPT = path.resolve(HERE, "..", "hc-siapkan.sh");
const SHIM = path.join(HERE, "deploy-swap-shim");
const GIT_ENV = {
  GIT_AUTHOR_NAME: "uji",
  GIT_AUTHOR_EMAIL: "uji@example.invalid",
  GIT_COMMITTER_NAME: "uji",
  GIT_COMMITTER_EMAIL: "uji@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
process.umask(0o022);

type Env = Record<string, string | undefined>;
interface Fx {
  root: string;
  origin: string;
  dest: string;
  karantina: string;
  buildState: string;
  prev: string;
  revs: string[];
  side: string;
  env: Env;
}

function sh(cmd: string, args: string[], env: Env = {}): string {
  const r = spawnSync(cmd, args, { env: { ...process.env, ...GIT_ENV, ...env }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} gagal: ${r.stderr}`);
  return r.stdout.trim();
}
const git = (dir: string, ...args: string[]) => sh("/usr/bin/git", ["-C", dir, ...args]);

let fx: Fx;

function setup(): Fx {
  const root = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-sp-"));
  const origin = path.join(root, "src.git");
  sh("/usr/bin/git", ["init", "-q", "-b", "main", origin]);
  const commit = (v: number) => {
    writeFileSync(path.join(origin, "package.json"), `{"name":"dummy"}\n`);
    writeFileSync(path.join(origin, "package-lock.json"), `{"lock":${v}}\n`);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", `v${v}`);
    return git(origin, "rev-parse", "HEAD");
  };
  const revs = ["", commit(1), commit(2)];
  git(origin, "checkout", "-q", "-b", "cabang");
  const side = commit(3);
  git(origin, "checkout", "-q", "main");
  const buildState = path.join(root, "build");
  mkdirSync(buildState);
  const state = path.join(root, "state");
  mkdirSync(state);
  const u = os.userInfo();
  return {
    root,
    origin,
    dest: path.join(root, "live.incoming"),
    karantina: path.join(root, "karantina"),
    buildState,
    prev: path.join(root, "prev"),
    revs,
    side,
    env: {
      ...GIT_ENV,
      PATH: `${SHIM}:${process.env.PATH}`,
      HC_LIVE: path.join(root, "live"),
      HC_PREV: path.join(root, "prev"),
      HC_LOCK: path.join(root, "prev.lock"),
      HC_SRC_REPO: origin,
      HC_BUILD_STATE: buildState,
      HC_BUILD_USER: u.username,
      HC_TEST_SAME_UID: "1",
      HC_OWNER: `${u.uid}:${u.gid}`,
      HC_INCOMING: path.join(root, "live.incoming"),
      HC_KARANTINA: path.join(root, "karantina"),
      HC_PGREP: path.join(HERE, "fake-pgrep.sh"),
      HC_TEST_STATE: state,
    },
  };
}

function run(args: string[], env: Env = {}): { status: number | null; out: string } {
  const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...process.env, ...fx.env, ...env }, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Semua entri di bawah dir (tanpa mengikuti symlink). */
function walk(dir: string, acc: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    acc.push(p);
    const st = lstatSync(p);
    if (st.isDirectory()) walk(p, acc);
  }
  return acc;
}

beforeEach(() => {
  fx = setup();
});
afterEach(() => {
  if (!process.env.HC_SIAPKAN_KEEP) rmSync(fx.root, { recursive: true, force: true });
});

describe("hc-siapkan.sh: jalur sukses", () => {
  it("build → karantina → periksa → build-dir milik pemilik di rev itu", () => {
    const rev = fx.revs[2];
    const r = run([rev]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`SIAP: rev=${rev} build_id=b${rev.slice(0, 7)} build-dir=${fx.dest}`);
    expect(readFileSync(path.join(fx.root, "state", "starts"), "utf8")).toContain(`start hermes-client-build@${rev}.service`);
    expect(git(fx.dest, "rev-parse", "HEAD")).toBe(rev);
    expect(git(fx.dest, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(readFileSync(path.join(fx.dest, ".hc-siapkan"), "utf8")).toBe(`hc-siapkan ${rev}\n`);
    expect(readFileSync(path.join(fx.dest, ".next", "HC_SOURCE_REV"), "utf8").trim()).toBe(rev);
    expect(existsSync(path.join(fx.dest, "node_modules", ".package-lock.json"))).toBe(true);
    expect(lstatSync(path.join(fx.dest, "node_modules", ".bin", "cli")).isSymbolicLink()).toBe(true);
    // pemilik + tak bisa ditulis grup/lainnya
    const uid = os.userInfo().uid;
    for (const p of walk(path.join(fx.dest, ".next")).concat(walk(path.join(fx.dest, "node_modules")))) {
      const st = lstatSync(p);
      expect(st.uid, p).toBe(uid);
      if (!st.isSymbolicLink()) expect(st.mode & 0o022, p).toBe(0);
    }
    // hasil build user build sudah tidak ada di tempat asal; karantina kosong
    expect(existsSync(path.join(fx.buildState, "keluar", rev))).toBe(false);
    expect(readdirSync(fx.karantina)).toEqual([]);
    expect(lstatSync(fx.karantina).mode & 0o777).toBe(0o700);
  });

  it("symlink relatif di dalam pohon diterima; berkas group/other-writable dinormalisasi", () => {
    const r = run([fx.revs[2]], { HC_TEST_BUILD_MODE: "ok-link,groupw" });
    expect(r.status, r.out).toBe(0);
    const cli = path.join(fx.dest, "node_modules", "pkg", "bin", "cli.js");
    expect(lstatSync(cli).mode & 0o022).toBe(0);
  });

  it("idempoten: dijalankan ulang menimpa build-dir lama milik pemilik", () => {
    expect(run([fx.revs[1]]).status).toBe(0);
    const r = run([fx.revs[2]]);
    expect(r.status, r.out).toBe(0);
    expect(git(fx.dest, "rev-parse", "HEAD")).toBe(fx.revs[2]);
  });

  it("--ke <dir> (langkah manual C) dengan transaksi tertunda yang src-nya direktori lain", () => {
    writeFileSync(`${fx.prev}.journal`, `v=2\nsrc=${fx.dest}\n`);
    const other = path.join(fx.root, "live-pulih");
    const r = run([fx.revs[1], "--ke", other]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("PERINGATAN: ada transaksi tertunda");
    expect(git(other, "rev-parse", "HEAD")).toBe(fx.revs[1]);
  });
});

describe("hc-siapkan.sh: ditolak tanpa memasang apa pun", () => {
  const cases: [string, RegExp][] = [
    ["abs-link", /symlink absolut/],
    ["escape-link", /symlink keluar pohon/],
    ["outlink", /symlink keluar pohon/],
    ["fifo", /berkas khusus/],
    ["setuid", /setuid\/setgid/],
    ["stamp", /cap \.next\/HC_SOURCE_REV/],
    ["extra", /isi teratas/],
    ["hardlink", /hardlink/],
  ];
  for (const [mode, why] of cases) {
    // setuid: dilewati bila lingkungan menolak membuat setuid (mis. di dalam unit build yang dikeraskan).
    const lewati = mode === "setuid" && !SETUID_OK;
    it.skipIf(lewati)(`pohon build berisi ${mode}${lewati ? " (dilewati: chmod u+s ditolak lingkungan ini)" : ""}`, () => {
      const r = run([fx.revs[2]], { HC_TEST_BUILD_MODE: mode });
      expect(r.status, r.out).toBe(1);
      expect(r.out).toMatch(why);
      expect(r.out).toContain("ditolak");
      expect(existsSync(fx.dest)).toBe(false);
    });
  }

  it("hasil build berupa symlink (keluar/<rev> → di luar)", () => {
    const r = run([fx.revs[2]], { HC_TEST_BUILD_MODE: "symout" });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/tidak ada atau symlink/);
    expect(existsSync(fx.dest)).toBe(false);
  });

  it("build gagal", () => {
    const r = run([fx.revs[2]], { HC_TEST_BUILD_MODE: "fail" });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/GAGAL: build gagal; log: journalctl -u hermes-client-build@/);
    expect(existsSync(fx.dest)).toBe(false);
  });

  it("user build belum diam (proses masih ada / pgrep galat / unit masih aktif)", () => {
    for (const [env, why] of [
      [{ HC_TEST_PGREP: "busy" }, /belum beku/],
      [{ HC_TEST_PGREP: "err" }, /pgrep gagal/],
      [{ HC_TEST_BUILD_STATE: "deactivating" }, /masih deactivating/],
    ] as [Env, RegExp][]) {
      const r = run([fx.revs[2]], env);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toMatch(why);
      expect(existsSync(fx.dest)).toBe(false);
      // pohon tetap di tempat user build (belum dikarantina)
      expect(existsSync(path.join(fx.buildState, "keluar", fx.revs[2], ".next"))).toBe(true);
    }
  });

  it("rev bukan leluhur main kecuali --bukan-main; rev tidak ada; argumen salah", () => {
    let r = run([fx.side]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/bukan leluhur refs\/heads\/main/);
    expect(existsSync(path.join(fx.root, "state", "starts"))).toBe(false); // belum build apa pun
    r = run([fx.side, "--bukan-main"]);
    expect(r.status, r.out).toBe(0);
    r = run(["0".repeat(40)]);
    expect(r.out).toMatch(/tidak ada di/);
    for (const args of [[], ["HEAD"], [fx.revs[1], fx.revs[2]], [fx.revs[1], "--ke", "relatif"], [fx.revs[1], "--x"]]) {
      expect(run(args).status, args.join(" ")).toBe(1);
    }
  });

  it("tujuan = src= transaksi tertunda ditolak", () => {
    writeFileSync(`${fx.prev}.journal`, `v=2\nsrc=${fx.dest}\n`);
    const r = run([fx.revs[2]]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/src= transaksi tertunda/);
  });

  it("W1: tujuan di luar allowlist ditolak SEBELUM build dan tanpa menghapus apa pun", () => {
    const live = fx.env.HC_LIVE!;
    mkdirSync(path.join(live, ".next"), { recursive: true });
    writeFileSync(path.join(live, ".next", "BUILD_ID"), "b1");
    mkdirSync(fx.karantina, { mode: 0o700 });
    writeFileSync(path.join(fx.karantina, "jangan-hapus"), "x");
    const cases: [string, RegExp][] = [
      [path.join(live, ".next"), /harus langsung di/],
      [path.join(live, ".."), /nama tujuan harus|harus langsung di/],
      [`${live}/../live.incoming/..`, /nama tujuan harus|harus langsung di/],
      [live, /nama tujuan harus/],
      [fx.prev, /nama tujuan harus/],
      [fx.karantina, /nama tujuan harus/],
      [fx.origin, /nama tujuan harus/],
      [fx.buildState, /nama tujuan harus/],
      ["/", /harus langsung di|nama tujuan harus/],
      [path.join(fx.root, "lain", "live.incoming"), /harus langsung di/],
    ];
    for (const [dest, why] of cases) {
      const r = run([fx.revs[2], "--ke", dest]);
      expect(r.status, `${dest}: ${r.out}`).toBe(1);
      expect(r.out, dest).toMatch(why);
    }
    expect(existsSync(path.join(fx.root, "state", "starts"))).toBe(false); // tidak ada build
    expect(readFileSync(path.join(live, ".next", "BUILD_ID"), "utf8")).toBe("b1");
    expect(existsSync(path.join(fx.karantina, "jangan-hapus"))).toBe(true);
    expect(existsSync(fx.origin)).toBe(true);
  });

  it("W1: tujuan yang sudah ada tanpa penanda hc-siapkan, atau berupa symlink, tidak dihapus", () => {
    mkdirSync(fx.dest);
    writeFileSync(path.join(fx.dest, "milik-orang"), "x");
    let r = run([fx.revs[2]]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/tanpa penanda \.hc-siapkan/);
    expect(existsSync(path.join(fx.dest, "milik-orang"))).toBe(true);
    rmSync(fx.dest, { recursive: true });
    const sasaran = path.join(fx.root, "sasaran");
    mkdirSync(sasaran);
    writeFileSync(path.join(sasaran, ".hc-siapkan"), "hc-siapkan x\n");
    symlinkSync(sasaran, fx.dest);
    r = run([fx.revs[2]]);
    expect(r.status).toBe(1);
    expect(existsSync(path.join(sasaran, ".hc-siapkan"))).toBe(true);
  });

  it("S2: mirror yang bisa ditulis grup/lainnya ditolak sebelum build", () => {
    chmodSync(path.join(fx.origin, ".git", "refs", "heads"), 0o775);
    const r = run([fx.revs[2]]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/mirror .* bisa ditulis grup\/lainnya: .*refs\/heads/);
    expect(existsSync(path.join(fx.root, "state", "starts"))).toBe(false);
  });

  it("lock dipegang deploy-swap lain", () => {
    const r = spawnSync("flock", [fx.env.HC_LOCK!, "bash", SCRIPT, fx.revs[2]], {
      env: { ...process.env, ...fx.env },
      encoding: "utf8",
    });
    // flock luar memegang lock; skrip di dalamnya membuka lock yang sama → ditolak
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toMatch(/lock .* dipegang/);
  });

  it("dijalankan bukan sebagai pemilik hasil", () => {
    const r = run([fx.revs[2]], { HC_OWNER: "0:0" });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/harus dijalankan sebagai uid 0/);
  });
});
