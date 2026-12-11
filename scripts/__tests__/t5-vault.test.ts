/**
 * Uji stub scripts/t5-vault.sh (saat cutover ke-pwa / rollback ke-root) di direktori sementara.
 * "root" dan "hermes-pwa" = user saat ini (HC_ROOT_OWNER, HC_PWA_USER); pgrep = fake-pgrep.sh.
 *
 * Fokus (review #17 W1/W2): root tidak pernah mengikuti symlink yang ditanam PWA (vault, pwa-secrets,
 * berkas), tidak pernah menulis ke target symlink, dan tidak pernah menimpa vault hidup dengan salinan
 * basi saat diulang.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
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
const SCRIPT = path.resolve(HERE, "..", "t5-vault.sh");
process.umask(0o022);

let root: string;
let V: string; // vault lama milik "root"
let N: string; // StateDirectory hermes-pwa
let C: string; // cadangan
let T: string; // penanda cutover
let env: Record<string, string>;

const tulis = (p: string, isi: string) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, isi);
};

beforeEach(() => {
  root = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-vault-"));
  V = path.join(root, "root-hermes", "vault");
  N = path.join(root, "var-lib-hermes-pwa");
  C = path.join(root, "cadangan");
  T = path.join(root, "cutover.selesai");
  mkdirSync(V, { recursive: true, mode: 0o700 });
  mkdirSync(C, { mode: 0o700 });
  chmodSync(V, 0o700);
  chmodSync(C, 0o700);
  tulis(path.join(V, "pwa-push-subs.json"), "[subs-lama]");
  tulis(path.join(V, "ledger-push-state.json"), "{state-lama}");
  tulis(path.join(V, "pwa-widget-token"), "token-widget");
  tulis(path.join(V, "ledger-push.lock.7"), "lock");
  mkdirSync(path.join(V, "pwa-secrets"), { mode: 0o700 });
  chmodSync(path.join(V, "pwa-secrets"), 0o700);
  tulis(path.join(V, "pwa-secrets", "api-key"), "rahasia-lama");
  const u = os.userInfo();
  env = {
    PATH: process.env.PATH ?? "",
    HC_T5_VAULT_LAMA: V,
    HC_T5_PWA_HOME: N,
    HC_T5_CADANGAN: C,
    HC_T5_PENANDA: T,
    HC_PWA_USER: u.username,
    HC_ROOT_OWNER: `${u.uid}:${u.gid}`,
    HC_PGREP: path.join(HERE, "fake-pgrep.sh"),
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(mode: string, extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, mode], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const isi = (p: string) => readFileSync(p, "utf8");
const mode = (p: string) => statSync(p).mode & 0o777;

describe("t5-vault.sh ke-pwa (saat cutover)", () => {
  it("menyalin berkas PWA + pwa-secrets (0600, dir 0700), tanpa lock, lalu menulis penanda", () => {
    const r = run("ke-pwa");
    expect(r.status, r.out).toBe(0);
    expect(isi(path.join(N, "vault", "pwa-push-subs.json"))).toBe("[subs-lama]");
    expect(isi(path.join(N, "vault", "pwa-widget-token"))).toBe("token-widget");
    expect(isi(path.join(N, "vault", "pwa-secrets", "api-key"))).toBe("rahasia-lama");
    expect(existsSync(path.join(N, "vault", "ledger-push.lock.7"))).toBe(false);
    expect(mode(path.join(N, "vault"))).toBe(0o700);
    expect(mode(path.join(N, "vault", "pwa-secrets"))).toBe(0o700);
    expect(mode(path.join(N, "vault", "pwa-push-subs.json"))).toBe(0o600);
    expect(existsSync(T)).toBe(true);
  });

  it("vault baru yang sudah ada berupa SYMLINK (ke 'etc') disingkirkan utuh; target tidak disentuh", () => {
    const etc = path.join(root, "etc");
    mkdirSync(etc, { mode: 0o755 });
    chmodSync(etc, 0o755);
    tulis(path.join(etc, "passwd"), "root:x:0:0");
    mkdirSync(N, { mode: 0o700 });
    chmodSync(N, 0o700);
    symlinkSync(etc, path.join(N, "vault"));
    const r = run("ke-pwa");
    expect(r.status, r.out).toBe(0);
    expect(mode(etc)).toBe(0o755); // bukan chmod/chown target
    expect(readdirSync(etc).sort()).toEqual(["passwd"]); // tidak ada salinan di target
    expect(lstatSync(path.join(N, "vault")).isSymbolicLink()).toBe(false);
    const sisa = readdirSync(C).filter((n) => n.startsWith("vault-"));
    expect(sisa).toHaveLength(1);
    expect(lstatSync(path.join(C, sisa[0])).isSymbolicLink()).toBe(true);
  });

  it("StateDirectory sendiri berupa symlink → STOP tanpa menyentuh apa pun", () => {
    const lain = path.join(root, "lain");
    mkdirSync(lain);
    symlinkSync(lain, N);
    const r = run("ke-pwa");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/bukan direktori asli/);
    expect(readdirSync(lain)).toEqual([]);
    expect(existsSync(T)).toBe(false);
  });

  it("pwa-secrets lama berupa symlink → STOP; berkas vault lama berupa symlink/hardlink → dilewati", () => {
    const ssh = path.join(root, "ssh");
    tulis(path.join(ssh, "id_ed25519"), "KUNCI-SSH");
    rmSync(path.join(V, "pwa-secrets"), { recursive: true });
    symlinkSync(ssh, path.join(V, "pwa-secrets"));
    rmSync(path.join(V, "pwa-push-subs.json"));
    symlinkSync(path.join(ssh, "id_ed25519"), path.join(V, "pwa-push-subs.json"));
    linkSync(path.join(ssh, "id_ed25519"), path.join(V, "ledger-push-status.json"));
    const r = run("ke-pwa");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/pwa-secrets bukan direktori asli/);
    expect(existsSync(path.join(N, "vault"))).toBe(false); // STOP sebelum menulis apa pun
    expect(existsSync(T)).toBe(false);
    // tanpa pwa-secrets symlink: berkas symlink/hardlink dilewati, sisanya disalin
    rmSync(path.join(V, "pwa-secrets"));
    const r2 = run("ke-pwa");
    expect(r2.status, r2.out).toBe(0);
    expect(r2.out).toMatch(/LEWATI pwa-push-subs\.json/);
    expect(r2.out).toMatch(/LEWATI ledger-push-status\.json/);
    expect(existsSync(path.join(N, "vault", "pwa-push-subs.json"))).toBe(false);
    expect(existsSync(path.join(N, "vault", "ledger-push-status.json"))).toBe(false);
    expect(isi(path.join(N, "vault", "ledger-push-state.json"))).toBe("{state-lama}");
  });

  it("W2: diulang setelah selesai → STOP, vault hidup tidak ditimpa salinan basi", () => {
    expect(run("ke-pwa").status).toBe(0);
    writeFileSync(path.join(N, "vault", "pwa-push-subs.json"), "[subs-baru-hidup]");
    const r = run("ke-pwa");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/penanda .* sudah ada/);
    expect(isi(path.join(N, "vault", "pwa-push-subs.json"))).toBe("[subs-baru-hidup]");
  });

  it("proses hermes-pwa masih ada / pgrep galat → STOP", () => {
    expect(run("ke-pwa", { HC_TEST_PGREP: "busy" }).out).toMatch(/masih ada proses/);
    expect(run("ke-pwa", { HC_TEST_PGREP: "err" }).out).toMatch(/pgrep gagal/);
    expect(existsSync(path.join(N, "vault"))).toBe(false);
  });
});

describe("t5-vault.sh ke-root (rollback)", () => {
  beforeEach(() => {
    expect(run("ke-pwa").status).toBe(0);
    // data baru yang ditulis unit hermes-client selama berjalan
    writeFileSync(path.join(N, "vault", "pwa-push-subs.json"), "[subs-baru]");
    writeFileSync(path.join(N, "vault", "pwa-secrets", "kunci-baru"), "rahasia-baru");
  });

  it("menyalin balik data baru ke vault lama (0600) tanpa token widget", () => {
    rmSync(path.join(V, "pwa-widget-token"));
    const r = run("ke-root");
    expect(r.status, r.out).toBe(0);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-baru]");
    expect(isi(path.join(V, "pwa-secrets", "kunci-baru"))).toBe("rahasia-baru");
    expect(mode(path.join(V, "pwa-secrets", "kunci-baru"))).toBe(0o600);
    expect(existsSync(path.join(V, "pwa-widget-token"))).toBe(false);
  });

  it("W1 PoC: pwa-secrets diganti symlink ke '/root/.ssh' → STOP, tidak ada yang disalin", () => {
    const ssh = path.join(root, "root-ssh");
    tulis(path.join(ssh, "id_ed25519"), "KUNCI-SSH");
    rmSync(path.join(N, "vault", "pwa-secrets"), { recursive: true });
    symlinkSync(ssh, path.join(N, "vault", "pwa-secrets"));
    const r = run("ke-root");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/pwa-secrets bukan direktori asli/);
    expect(existsSync(path.join(V, "pwa-secrets", "id_ed25519"))).toBe(false);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-lama]"); // tidak ada salinan sebagian
  });

  it("vault baru diganti symlink → STOP", () => {
    const lain = path.join(root, "lain");
    mkdirSync(lain);
    tulis(path.join(lain, "pwa-push-subs.json"), "[palsu]");
    rmSync(path.join(N, "vault"), { recursive: true });
    symlinkSync(lain, path.join(N, "vault"));
    const r = run("ke-root");
    expect(r.status).toBe(1);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-lama]");
  });

  it("berkas di vault baru berupa symlink/hardlink ke rahasia root → dilewati, isi tidak ikut", () => {
    const rahasia = path.join(root, "rahasia-root");
    tulis(rahasia, "RAHASIA-ROOT");
    rmSync(path.join(N, "vault", "pwa-push-subs.json"));
    symlinkSync(rahasia, path.join(N, "vault", "pwa-push-subs.json"));
    symlinkSync(rahasia, path.join(N, "vault", "pwa-secrets", "curian"));
    linkSync(rahasia, path.join(N, "vault", "pwa-secrets", "curian2"));
    const r = run("ke-root");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/LEWATI pwa-push-subs\.json/);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-lama]");
    expect(existsSync(path.join(V, "pwa-secrets", "curian"))).toBe(false);
    expect(existsSync(path.join(V, "pwa-secrets", "curian2"))).toBe(false);
    expect(isi(path.join(V, "pwa-secrets", "kunci-baru"))).toBe("rahasia-baru");
  });

  it("W1: ke-root dua kali → yang kedua STOP; data baru unit lama tidak ditimpa salinan basi", () => {
    const r1 = run("ke-root");
    expect(r1.status, r1.out).toBe(0);
    expect(existsSync(T)).toBe(false);
    expect(readdirSync(root).filter((n) => n.startsWith("cutover.selesai.dibalik-"))).toHaveLength(1);
    // unit lama hidup lagi dan menulis data baru; lalu rollback diulang (mis. health gagal di blok pertama)
    writeFileSync(path.join(V, "pwa-push-subs.json"), "[hidup-unit-lama]");
    const r2 = run("ke-root");
    expect(r2.status).toBe(1);
    expect(r2.out).toMatch(/penanda .* tidak ada/);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[hidup-unit-lama]");
    // cutover bisa diulang (penanda sudah tidak ada) dan menyalin data terbaru unit lama
    const r3 = run("ke-pwa");
    expect(r3.status, r3.out).toBe(0);
    expect(isi(path.join(N, "vault", "pwa-push-subs.json"))).toBe("[hidup-unit-lama]");
  });

  it("ke-root STOP di tengah (symlink) → penanda TETAP ada (data belum disalin balik)", () => {
    rmSync(path.join(N, "vault", "pwa-secrets"), { recursive: true });
    symlinkSync(path.join(root, "x"), path.join(N, "vault", "pwa-secrets"));
    expect(run("ke-root").status).toBe(1);
    expect(existsSync(T)).toBe(true);
  });

  it("W2: tanpa penanda (rollback kedua / cutover belum menyalin) → STOP tanpa menyalin", () => {
    rmSync(T);
    const r = run("ke-root");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/penanda .* tidak ada/);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-lama]");
  });

  it("proses hermes-pwa masih jalan → STOP", () => {
    const r = run("ke-root", { HC_TEST_PGREP: "busy" });
    expect(r.status).toBe(1);
    expect(isi(path.join(V, "pwa-push-subs.json"))).toBe("[subs-lama]");
  });
});
