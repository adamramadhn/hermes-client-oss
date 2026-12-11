/**
 * Uji scripts/stamp-build.sh di repo dummy: cap .next/HC_SOURCE_REV hanya = HEAD bila tree
 * benar-benar bersih. File untracked yang tidak di-ignore ikut masuk build (mis. komponen baru
 * yang lupa di-commit), jadi diperlakukan sama seperti tree kotor: cap "<rev>-dirty" (ditolak
 * deploy-swap.sh).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const STAMP = path.resolve(HERE, "..", "stamp-build.sh");
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "uji",
  GIT_AUTHOR_EMAIL: "uji@example.invalid",
  GIT_COMMITTER_NAME: "uji",
  GIT_COMMITTER_EMAIL: "uji@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

let repo: string;
let rev: string;
const git = (...args: string[]) => {
  const r = spawnSync("git", ["-C", repo, ...args], { env: ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const stamp = (phase: "pre" | "post") => spawnSync("bash", [path.join(repo, "scripts", "stamp-build.sh"), phase], { env: ENV, encoding: "utf8" });
/** prebuild → "build" (.next dibuat) → postbuild; hasil = isi cap. */
function build(during?: () => void): string {
  expect(stamp("pre").status).toBe(0);
  mkdirSync(path.join(repo, ".next"), { recursive: true });
  during?.();
  expect(stamp("post").status).toBe(0);
  return readFileSync(path.join(repo, ".next", "HC_SOURCE_REV"), "utf8").trim();
}

beforeEach(() => {
  repo = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-stamp-"));
  spawnSync("git", ["init", "-q", repo], { env: ENV });
  mkdirSync(path.join(repo, "scripts"));
  copyFileSync(STAMP, path.join(repo, "scripts", "stamp-build.sh"));
  writeFileSync(path.join(repo, ".gitignore"), "/node_modules\n/.next/\n*.log\nnext-env.d.ts\n");
  writeFileSync(path.join(repo, "app.ts"), "export {};\n");
  git("add", "-A");
  git("commit", "-q", "-m", "v1");
  rev = git("rev-parse", "HEAD");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("stamp-build.sh", () => {
  it("tree bersih → cap = HEAD", () => {
    expect(build()).toBe(rev);
  });

  it("file ter-track berubah → <rev>-dirty", () => {
    writeFileSync(path.join(repo, "app.ts"), "export const x = 1;\n");
    expect(build()).toBe(`${rev}-dirty`);
  });

  it("file untracked yang TIDAK di-ignore → <rev>-dirty (seperti tree kotor)", () => {
    writeFileSync(path.join(repo, "komponen-baru.tsx"), "export {};\n");
    expect(build()).toBe(`${rev}-dirty`);
  });

  it("file untracked yang di-ignore (log, next-env.d.ts, node_modules) → tetap bersih", () => {
    writeFileSync(path.join(repo, "build.log"), "x\n");
    writeFileSync(path.join(repo, "next-env.d.ts"), "x\n");
    expect(build()).toBe(rev);
  });

  it("file untracked muncul selama build → ditolak", () => {
    expect(build(() => writeFileSync(path.join(repo, "baru.ts"), "x\n"))).toMatch(new RegExp(`^${rev}-dirty`));
  });

  // N3: cap yang tidak bisa ditulis tidak boleh menggagalkan build; build itu tanpa cap sah.
  it("cap tidak bisa ditulis (HC_SOURCE_REV.tmp berupa direktori) → exit 0, peringatan, tanpa cap", () => {
    expect(stamp("pre").status).toBe(0);
    mkdirSync(path.join(repo, ".next", "HC_SOURCE_REV.tmp"), { recursive: true });
    const r = stamp("post");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/cap \.next\/HC_SOURCE_REV tidak bisa ditulis/);
    expect(existsSync(path.join(repo, ".next", "HC_SOURCE_REV"))).toBe(false);
  });

  it("cap tidak bisa ditulis (disk penuh: HC_SOURCE_REV.tmp → /dev/full) → exit 0, tanpa cap", () => {
    expect(stamp("pre").status).toBe(0);
    mkdirSync(path.join(repo, ".next"), { recursive: true });
    spawnSync("ln", ["-s", "/dev/full", path.join(repo, ".next", "HC_SOURCE_REV.tmp")]);
    const r = stamp("post");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/tidak bisa ditulis/);
    expect(existsSync(path.join(repo, ".next", "HC_SOURCE_REV"))).toBe(false);
  });

  it("cap lama tidak bisa dihapus (HC_SOURCE_REV berupa direktori berisi) → exit 0, peringatan, bukan cap sah", () => {
    expect(stamp("pre").status).toBe(0);
    mkdirSync(path.join(repo, ".next", "HC_SOURCE_REV", "isi"), { recursive: true });
    const r = stamp("post");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/cap lama .* tidak bisa dihapus/);
    expect(statSync(path.join(repo, ".next", "HC_SOURCE_REV")).isDirectory()).toBe(true); // deploy-swap: tak terbaca → tolak
  });

  it("prebuild tidak bisa menulis rev (hc-build-rev berupa direktori) → exit 0; postbuild menandai cap ditolak", () => {
    mkdirSync(path.join(repo, "node_modules", ".cache", "hc-build-rev", "isi"), { recursive: true });
    const pre = stamp("pre");
    expect(pre.status).toBe(0);
    mkdirSync(path.join(repo, ".next"), { recursive: true });
    const post = stamp("post");
    expect(post.status).toBe(0);
    expect(readFileSync(path.join(repo, ".next", "HC_SOURCE_REV"), "utf8").trim()).toBe(`${rev}-berubah-selama-build`);
  });
});
