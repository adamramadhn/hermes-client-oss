/**
 * Uji scripts/hc-build.sh (T5: build sebagai hermes-build) dengan npm palsu (HC_NPM): urutan langkah,
 * `npm ci --ignore-scripts`, tes dengan --maxWorkers=2, cap rev wajib cocok, dan bentuk keluaran yang
 * diharapkan hc-siapkan.sh (keluar/<rev>/{.next,node_modules,rev}, tanpa .next/cache).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCRIPT = path.resolve(HERE, "..", "hc-build.sh");
const GIT_ENV = {
  GIT_AUTHOR_NAME: "uji",
  GIT_AUTHOR_EMAIL: "uji@example.invalid",
  GIT_COMMITTER_NAME: "uji",
  GIT_COMMITTER_EMAIL: "uji@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

// npm palsu: mencatat argumen; `ci` membuat node_modules, `run build` membuat .next bercap HEAD.
const FAKE_NPM = `#!/usr/bin/env bash
set -eu
echo "$*" >>"$HC_TEST_LOG"
case " $* " in *" \${HC_TEST_NPM_FAIL:-@tidak@} "*) echo "npm palsu gagal: $*" >&2; exit 1 ;; esac
case "$1" in
  ci) mkdir -p node_modules && echo '{}' >node_modules/.package-lock.json ;;
  run) if [ "$2" = build ]; then
         mkdir -p .next/cache/webpack .next/static
         echo bX >.next/BUILD_ID
         echo "\${HC_TEST_STAMP:-$(git rev-parse HEAD)}" >.next/HC_SOURCE_REV
       fi ;;
esac
`;

interface Fx {
  root: string;
  repo: string;
  state: string;
  log: string;
  rev: string;
  env: Record<string, string>;
}
let fx: Fx;

function sh(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { env: { ...process.env, ...GIT_ENV }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeEach(() => {
  const root = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-build-"));
  const repo = path.join(root, "src.git");
  sh("/usr/bin/git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(path.join(repo, "package.json"), "{}\n");
  sh("/usr/bin/git", ["-C", repo, "add", "-A"]);
  sh("/usr/bin/git", ["-C", repo, "commit", "-q", "-m", "v1"]);
  const rev = sh("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"]);
  const state = path.join(root, "state");
  mkdirSync(state);
  const npm = path.join(root, "npm");
  writeFileSync(npm, FAKE_NPM);
  chmodSync(npm, 0o755);
  const log = path.join(root, "npm.log");
  fx = { root, repo, state, log, rev, env: { HC_BUILD_STATE: state, HC_SRC_REPO: repo, HC_NPM: npm, HC_TEST_LOG: log } };
});
afterEach(() => rmSync(fx.root, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...process.env, ...GIT_ENV, ...fx.env, ...env }, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("hc-build.sh", () => {
  it("urutan langkah, --ignore-scripts, keluaran lengkap tanpa .next/cache, kerja dibersihkan", () => {
    // sisa build lama harus hilang
    mkdirSync(path.join(fx.state, "keluar", "sisa"), { recursive: true });
    const r = run([fx.rev]);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(fx.log, "utf8").trim().split("\n")).toEqual([
      "ci --ignore-scripts --no-audit --no-fund",
      "run lint",
      "run typecheck",
      "test -- --maxWorkers=2",
      "run build",
    ]);
    const out = path.join(fx.state, "keluar", fx.rev);
    expect(readdirSync(path.join(fx.state, "keluar"))).toEqual([fx.rev]);
    expect(readdirSync(out).sort()).toEqual([".next", "node_modules", "rev"]);
    expect(readFileSync(path.join(out, "rev"), "utf8").trim()).toBe(fx.rev);
    expect(existsSync(path.join(out, ".next", "cache"))).toBe(false);
    expect(existsSync(path.join(fx.state, "kerja"))).toBe(false);
    expect(r.out).toContain(`OK: ${out} (BUILD_ID bX)`);
  });

  it("langkah gagal (mis. tes) → tanpa keluaran", () => {
    const r = run([fx.rev], { HC_TEST_NPM_FAIL: "--maxWorkers=2" });
    expect(r.status).not.toBe(0);
    expect(existsSync(path.join(fx.state, "keluar", fx.rev))).toBe(false);
    expect(readFileSync(fx.log, "utf8")).toContain("test -- --maxWorkers=2");
    expect(readFileSync(fx.log, "utf8")).not.toContain("run build");
  });

  it("cap rev tidak cocok (tree kotor) → ditolak tanpa keluaran", () => {
    const r = run([fx.rev], { HC_TEST_STAMP: `${fx.rev}-dirty` });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/cap \.next\/HC_SOURCE_REV = '.*-dirty'/);
    expect(existsSync(path.join(fx.state, "keluar", fx.rev))).toBe(false);
  });

  it("rev tidak sah / tidak ada; state bukan direktori milik sendiri", () => {
    expect(run(["main"]).status).toBe(1);
    expect(run(["0".repeat(40)]).status).not.toBe(0);
    expect(existsSync(path.join(fx.state, "keluar", "0".repeat(40)))).toBe(false);
    expect(run([fx.rev], { HC_BUILD_STATE: path.join(fx.root, "tidak-ada") }).out).toMatch(/harus direktori milik/);
  });
});
