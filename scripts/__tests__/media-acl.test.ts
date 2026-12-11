/**
 * K3: normalisasi ACL store lampiran Hermes (scripts/hermes-media-acl.sh, deploy/systemd/hermes-media-acl.*).
 * Invarian unit (seperti unit-t5.test.ts) + perilaku setfacl sungguhan di direktori sementara
 * (/var/tmp atau TMPDIR) dengan user `nobody` sebagai pengganti hermes-pwa. Tes perilaku dilewati
 * (dengan alasan) bila setfacl/getfacl tidak ada atau sistem berkas tidak mendukung ACL.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const SKRIP = path.join(ROOT, "scripts", "hermes-media-acl.sh");
const STORE = "/root/.hermes/cache/documents/native-inputs";

function keys(unit: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const line of unit.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith("[")) continue;
    const i = t.indexOf("=");
    m.set(t.slice(0, i), [...(m.get(t.slice(0, i)) ?? []), t.slice(i + 1)]);
  }
  return m;
}
const last = (m: Map<string, string[]>, k: string) => m.get(k)?.at(-1);

describe("unit hermes-media-acl", () => {
  const svc = keys(read("deploy/systemd/hermes-media-acl.service"));
  const pth = keys(read("deploy/systemd/hermes-media-acl.path"));
  const tmr = keys(read("deploy/systemd/hermes-media-acl.timer"));

  it("path: PathChanged pada store yang sama dengan sumber bind media unit PWA; TriggerLimit eksplisit", () => {
    expect(pth.get("PathChanged")).toEqual([STORE]);
    expect(pth.has("PathModified")).toBe(false);
    expect(last(pth, "Unit")).toBe("hermes-media-acl.service");
    expect(Number(last(pth, "TriggerLimitBurst"))).toBeGreaterThanOrEqual(20);
    expect(last(pth, "TriggerLimitIntervalSec")).toMatch(/^\d+s$/);
    const pwa = keys(read("deploy/systemd/hermes-client.service"));
    expect(pwa.get("BindReadOnlyPaths")).toContain(`-${STORE}:/opt/hermes-media`);
  });

  it("timer: jaring pengaman memicu service yang sama", () => {
    expect(last(tmr, "Unit")).toBe("hermes-media-acl.service");
    expect(last(tmr, "OnUnitInactiveSec")).toBeTruthy();
  });

  it("service: oneshot root tanpa kapabilitas; hanya store + StateDirectory yang bisa ditulis; tanpa jaringan", () => {
    expect(last(svc, "Type")).toBe("oneshot");
    expect(last(svc, "ExecStart")).toBe(`/usr/local/lib/hermes-client/hermes-media-acl.sh ${STORE}`);
    expect(last(svc, "User")).toBe("root");
    expect(last(svc, "CapabilityBoundingSet")).toBe("");
    expect(last(svc, "AmbientCapabilities")).toBe("");
    for (const [k, v] of [
      ["NoNewPrivileges", "yes"],
      ["ProtectSystem", "strict"],
      ["ProtectHome", "tmpfs"],
      ["PrivateNetwork", "yes"],
      ["PrivateTmp", "yes"],
      ["PrivateDevices", "yes"],
      ["RestrictNamespaces", "yes"],
      ["RestrictSUIDSGID", "yes"],
      ["SystemCallFilter", "@system-service"],
      ["IPAddressDeny", "any"],
      ["StateDirectory", "hermes-media-acl"],
    ]) {
      expect(last(svc, k), k).toBe(v);
    }
    expect(svc.get("BindPaths")).toEqual([`-${STORE}`]); // satu-satunya isi /root; store hilang → dilewati
    // S2a: store/induknya symlink → BindPaths men-chase sumber; ditolak sebelum namespace dibuat.
    const komponen = STORE.split("/").slice(1).map((_, i, a) => `/${a.slice(0, i + 1).join("/")}`);
    expect(svc.get("AssertPathIsSymbolicLink")).toEqual(komponen.map((p) => `!${p}`));
    expect((svc.get("Environment") ?? []).join(" ")).toContain(`HC_MEDIA_ACL_SUMBER=${STORE}`);
    expect(svc.has("ReadWritePaths")).toBe(false);
    expect(svc.has("BindReadOnlyPaths")).toBe(false);
    expect(svc.has("EnvironmentFile")).toBe(false);
  });

  it("skrip: setfacl -P (tanpa ikut symlink), find -P, tanpa m:: eksplisit, hardlink dilewati", () => {
    const kode = readFileSync(SKRIP, "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("#"))
      .join("\n");
    expect(kode).toContain('setfacl -P -m "u:$U:$1"');
    expect(kode).not.toMatch(/setfacl(?![^\n]*-P)[^\n]*-m/); // setiap setfacl -m memakai -P
    expect(kode).not.toMatch(/m::|-R\b/); // tanpa mask eksplisit; tanpa setfacl -R (find yang memilih entri)
    expect(kode).not.toMatch(/find -L|find (?!-P)/);
    expect(kode).toContain('find -P "$@" -type d -print0');
    expect(kode).toContain('find -P "$@" -type f -links 1 -print0');
    expect(statSync(SKRIP).mode & 0o100).toBe(0o100); // umask apa pun (mis. 0027)
    expect(spawnSync("git", ["-C", ROOT, "ls-files", "-s", "scripts/hermes-media-acl.sh"], { encoding: "utf8" }).stdout).toMatch(/^100755 /);
  });

  const SC = process.env.SHELLCHECK || "shellcheck";
  const adaSC = spawnSync(SC, ["--version"]).status === 0;
  it.skipIf(!adaSC && !process.env.CI)("skrip lolos shellcheck (wajib di CI)", () => {
    const r = spawnSync(SC, [SKRIP], { encoding: "utf8" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});

// ── perilaku setfacl sungguhan ──────────────────────────────────────────────────────────────

const TMP = process.env.TMPDIR && process.env.TMPDIR !== "/tmp" ? process.env.TMPDIR : "/var/tmp";
/**
 * User pengganti hermes-pwa untuk entri ACL bernama: `nobody`, atau user sendiri bila uid `nobody`
 * tidak terpetakan (mis. di dalam user namespace bwrap: setfacl → EINVAL). Hasil: [user, alasan lewati].
 */
function siapkanAcl(): [string, string | null] {
  if (spawnSync("setfacl", ["--version"]).status !== 0 || spawnSync("getfacl", ["--version"]).status !== 0) {
    return ["", "setfacl/getfacl tidak terpasang"];
  }
  const d = mkdtempSync(path.join(TMP, "hc-acl-cek-"));
  try {
    let galat = "";
    for (const u of ["nobody", os.userInfo().username]) {
      if (spawnSync("getent", ["passwd", u]).status !== 0) continue;
      const r = spawnSync("setfacl", ["-m", `u:${u}:r`, d], { encoding: "utf8" });
      if (r.status === 0) return [u, null];
      galat = r.stderr.trim();
    }
    return ["", `setfacl di ${TMP} gagal (${galat})`];
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
const [USER, alasanLewati] = siapkanAcl();
if (alasanLewati) console.warn(`[media-acl] tes perilaku dilewati: ${alasanLewati}`);

let base = "";
let D = "";
let S = "";
const H = (c: string) => c.repeat(64);

function jalan(env: Record<string, string> = {}, args: string[] = []) {
  return spawnSync("bash", [SKRIP, D, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HC_MEDIA_ACL_USER: USER, STATE_DIRECTORY: S, HC_MEDIA_ACL_JEDA: "0", ...env } as unknown as NodeJS.ProcessEnv,
  });
}
/** Entri ACL efektif untuk USER: "r--", "r-x", "---", atau null bila tidak ada entri. */
function efektif(p: string): string | null {
  const out = spawnSync("getfacl", ["-p", "-c", "-e", p], { encoding: "utf8" }).stdout;
  const m = new RegExp(`^user:${USER}:(\\S{3})(?:\\s+#effective:(\\S{3}))?`, "m").exec(out);
  return m ? (m[2] ?? m[1]) : null;
}
const mode = (p: string) => (statSync(p).mode & 0o7777).toString(8);
function berkas(p: string, isi: string, m: number) {
  writeFileSync(p, isi, { mode: m });
  spawnSync("chmod", [m.toString(8), p]);
}

describe.skipIf(alasanLewati !== null)(`perilaku hermes-media-acl.sh (setfacl, user ${USER || "-"})`, () => {
  beforeEach(() => {
    base = mkdtempSync(path.join(TMP, "hc-acl-"));
    D = path.join(base, "native-inputs");
    S = path.join(base, "state");
    mkdirSync(D, { mode: 0o700 });
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("bentuk produksi: default ACL ada tetapi mkdtemp 0700 / mkstemp 0600 → mask --- → dinormalkan", () => {
    expect(spawnSync("setfacl", ["-m", `u:${USER}:rX`, "-d", "-m", `u:${USER}:rX`, D]).status).toBe(0);
    const h = path.join(D, H("a"));
    mkdirSync(h, { mode: 0o700 });
    spawnSync("chmod", ["700", h]);
    berkas(path.join(h, "upload_x_.jpg"), "JPEG", 0o600);
    expect(efektif(h)).toBe("---"); // kondisi produksi (getfacl: #effective:---)
    expect(efektif(path.join(h, "upload_x_.jpg"))).toBe("---");

    const r = jalan();
    expect(r.status, r.stderr).toBe(0);
    expect(efektif(D)).toBe("r-x");
    expect(efektif(h)).toBe("r-x");
    expect(efektif(path.join(h, "upload_x_.jpg"))).toBe("r--"); // bukan r-x warisan default ACL
    expect(readFileSync(path.join(h, "upload_x_.jpg"), "utf8")).toBe("JPEG");
    // mode pemilik tetap; hanya kelas grup (= mask) yang mencerminkan ACL
    expect(mode(path.join(h, "upload_x_.jpg"))).toBe("640");
  });

  it("izin grup yang ada tidak dipotong (tanpa m:: eksplisit)", () => {
    berkas(path.join(D, "g.jpg"), "x", 0o660);
    expect(jalan().status).toBe(0);
    expect(efektif(path.join(D, "g.jpg"))).toBe("r--");
    const acl = spawnSync("getfacl", ["-p", "-c", path.join(D, "g.jpg")], { encoding: "utf8" }).stdout;
    expect(acl).toMatch(/^group::rw-$/m);
    expect(acl).toMatch(/^mask::rw-$/m);
  });

  it("symlink (tingkat-atas dan di dalam <hex>/) dan hardlink: target di luar store TIDAK diubah", () => {
    const luar = path.join(base, "luar");
    mkdirSync(luar, { mode: 0o700 });
    berkas(path.join(luar, "rahasia"), "s", 0o600);
    berkas(path.join(luar, "hardlink-sumber"), "h", 0o600);
    const h = path.join(D, H("b"));
    mkdirSync(h, { mode: 0o700 });
    symlinkSync(path.join(luar, "rahasia"), path.join(h, "tautan.jpg"));
    symlinkSync(luar, path.join(D, H("c")));
    symlinkSync(luar, path.join(h, "dir-tautan"));
    linkSync(path.join(luar, "hardlink-sumber"), path.join(h, "keras.jpg"));

    expect(jalan({}, ["--penuh"]).status).toBe(0);
    expect(efektif(h)).toBe("r-x");
    for (const p of [luar, path.join(luar, "rahasia"), path.join(luar, "hardlink-sumber")]) {
      expect(efektif(p), p).toBeNull();
    }
    expect(efektif(path.join(h, "keras.jpg"))).toBeNull(); // inode yang sama dengan berkas luar
  });

  it("DIR berupa symlink → PERINGATAN + dilewati, target tidak disentuh", () => {
    const asli = path.join(base, "asli");
    mkdirSync(asli, { mode: 0o700 });
    rmSync(D, { recursive: true });
    symlinkSync(asli, D);
    const r = jalan();
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/PERINGATAN: lewati/);
    expect(efektif(asli)).toBeNull();
  });

  it("INDUK store symlink → PERINGATAN + dilewati (realpath), target tidak disentuh", () => {
    const asli = path.join(base, "induk-asli");
    mkdirSync(path.join(asli, "native-inputs"), { recursive: true, mode: 0o700 });
    symlinkSync(asli, path.join(base, "induk"));
    const r = spawnSync("bash", [SKRIP, path.join(base, "induk", "native-inputs")], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HC_MEDIA_ACL_USER: USER, STATE_DIRECTORY: S, HC_MEDIA_ACL_JEDA: "0" } as unknown as NodeJS.ProcessEnv,
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/PERINGATAN: lewati .*induknya symlink/);
    expect(efektif(path.join(asli, "native-inputs"))).toBeNull();
  });

  it("store tidak ada → 'lewati' SEKALI (tidak membanjiri journal tiap menit), lalu normal lagi saat muncul", () => {
    rmSync(D, { recursive: true });
    expect(jalan().stdout).toMatch(/lewati: .* tidak ada/);
    const r2 = jalan();
    expect([r2.status, r2.stdout, r2.stderr]).toEqual([0, "", ""]);
    mkdirSync(D, { mode: 0o700 });
    expect(jalan().stdout).toMatch(/dinormalkan: semua/);
    rmSync(D, { recursive: true });
    expect(jalan().stdout).toMatch(/lewati/); // keadaan berubah lagi → dicetak lagi
  });

  /** setfacl palsu: path yang memuat GAGAL → galat (pesan $1), selain itu setfacl asli. */
  function shimSetfacl(pesan: string): string {
    const bin = path.join(base, "bin");
    mkdirSync(bin, { recursive: true });
    const asli = spawnSync("sh", ["-c", "command -v setfacl"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      path.join(bin, "setfacl"),
      `#!/bin/bash\nfor a in "$@"; do case "$a" in *GAGAL*) echo "setfacl: $a: ${pesan}" >&2; exit 1 ;; esac; done\nexec ${asli} "$@"\n`,
      { mode: 0o755 }
    );
    return `${bin}:${process.env.PATH ?? ""}`;
  }

  for (const pesan of ["Operation not permitted", "Read-only file system"]) {
    it(`setfacl gagal (${pesan}) → exit 1, tanpa 'dinormalkan', penanda TIDAK maju; setelah pulih entri tertangani`, async () => {
      const PATH = shimSetfacl(pesan);
      const ok = path.join(D, H("1"));
      mkdirSync(ok, { mode: 0o700 });
      expect(jalan({ PATH }).status).toBe(0); // penanda awal
      const penanda0 = statSync(path.join(S, "penanda")).mtimeMs;
      const penuh0 = statSync(path.join(S, "penanda-penuh")).mtimeMs;
      await new Promise((res) => setTimeout(res, 3200));
      const g = path.join(D, `GAGAL${H("2").slice(5)}`);
      mkdirSync(g, { mode: 0o700 });
      let r = jalan({ PATH });
      expect(r.status).toBe(1);
      expect(r.stdout).not.toMatch(/dinormalkan/);
      expect(r.stderr).toContain(pesan);
      expect(r.stderr).toMatch(/GAGAL: sebagian entri/);
      expect(statSync(path.join(S, "penanda")).mtimeMs).toBe(penanda0);
      // lintasan penuh yang gagal juga tidak memajukan penanda-penuh
      r = jalan({ PATH, HC_MEDIA_ACL_PENUH_MENIT: "0" });
      expect(r.status).toBe(1);
      expect(statSync(path.join(S, "penanda-penuh")).mtimeMs).toBe(penuh0);
      expect(readdirSync(S).filter((n) => /^(penanda\.|galat\.)/.test(n))).toEqual([]); // tanpa sisa tmp
      // pulih (setfacl asli): entri yang dulu gagal tertangani karena penanda tidak maju
      r = jalan();
      expect(r.status, r.stderr).toBe(0);
      expect(efektif(g)).toBe("r-x");
    }, 20_000);
  }

  it("entri hilang di tengah pemindaian (ENOENT) bukan kegagalan: exit 0, penanda maju", () => {
    const PATH = shimSetfacl("No such file or directory");
    mkdirSync(path.join(D, `GAGAL${H("3").slice(5)}`), { mode: 0o700 });
    const r = jalan({ PATH });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/dinormalkan/);
    expect(existsSync(path.join(S, "penanda"))).toBe(true);
  });

  it("lintasan penuh harian: chmod belakangan di <hex>/ lama (tak terlihat inkremental) diperbaiki", async () => {
    const h = path.join(D, H("4"));
    mkdirSync(h, { mode: 0o700 });
    berkas(path.join(h, "a.jpg"), "a", 0o600);
    expect(jalan().status).toBe(0);
    expect(efektif(path.join(h, "a.jpg"))).toBe("r--");
    await new Promise((res) => setTimeout(res, 3200)); // majukan penanda melewati ctime <hex>/
    jalan();
    spawnSync("chmod", ["600", path.join(h, "a.jpg")]); // mask --- lagi; ctime <hex>/ tidak berubah
    expect(efektif(path.join(h, "a.jpg"))).toBe("---");
    jalan(); // inkremental (penanda-penuh < 1 hari)
    expect(efektif(path.join(h, "a.jpg"))).toBe("---");
    const r = jalan({ HC_MEDIA_ACL_PENUH_MENIT: "0" });
    expect(r.stdout).toMatch(/dinormalkan: semua/);
    expect(efektif(path.join(h, "a.jpg"))).toBe("r--");
  }, 20_000);

  it("inkremental: rename tmp-dir masuk dan berkas baru di <hex>/ lama tertangkap; entri yang sudah benar tidak diproses ulang", async () => {
    const lama = path.join(D, H("d"));
    mkdirSync(lama, { mode: 0o700 });
    berkas(path.join(lama, "a.jpg"), "a", 0o600);
    expect(jalan().stdout).toMatch(/dinormalkan: semua/); // tanpa penanda → seluruh store
    expect(existsSync(path.join(S, "penanda"))).toBe(true);
    await new Promise((r) => setTimeout(r, 3200)); // lewati tumpang-tindih 2 dtk penanda
    jalan(); // entri yang ctime-nya berubah oleh lintasan pertama
    await new Promise((r) => setTimeout(r, 3200));
    expect(jalan().stdout).toBe(""); // stabil: setfacl tanpa perubahan tidak menyentuh ctime

    // pola mkdtemp di luar store lalu rename masuk (berkas di dalamnya mtime lama)
    const tmp = path.join(base, "tmp-x");
    mkdirSync(tmp, { mode: 0o700 });
    berkas(path.join(tmp, "upload_y_.jpg"), "y", 0o600);
    renameSync(tmp, path.join(D, H("e")));
    // berkas baru ke <hex>/ yang sudah ada (tidak terlihat watch .path)
    berkas(path.join(lama, "b.jpg"), "b", 0o600);
    const r = jalan();
    expect(r.stdout).toMatch(/dinormalkan: 2 entri/);
    expect(efektif(path.join(D, H("e"), "upload_y_.jpg"))).toBe("r--");
    expect(efektif(path.join(lama, "b.jpg"))).toBe("r--");
  }, 20_000);

  it("lintasan berulang menangkap berkas yang ditulis ke <hex>/ sesudah lintasan pertama; dipicu timer → satu lintasan", async () => {
    const h = path.join(D, H("f"));
    mkdirSync(h, { mode: 0o700 });
    const mulai = Date.now();
    const p = spawn("bash", [SKRIP, D], {
      env: { PATH: process.env.PATH ?? "", HC_MEDIA_ACL_USER: USER, STATE_DIRECTORY: S, HC_MEDIA_ACL_JEDA: "0 1" } as unknown as NodeJS.ProcessEnv,
    });
    await new Promise((r) => setTimeout(r, 400));
    berkas(path.join(h, "telat.jpg"), "t", 0o600);
    expect(await new Promise((r) => p.on("exit", r))).toBe(0);
    expect(efektif(path.join(h, "telat.jpg"))).toBe("r--");
    expect(Date.now() - mulai).toBeGreaterThanOrEqual(1000);

    const t0 = Date.now();
    expect(jalan({ HC_MEDIA_ACL_JEDA: "0 1 2", TRIGGER_UNIT: "hermes-media-acl.timer" }).status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 20_000);

  it("argumen salah → 2; user tidak ada → 1", () => {
    expect(jalan({}, ["--x"]).status).toBe(2);
    expect(jalan({ HC_MEDIA_ACL_PENUH_MENIT: "x" }).status).toBe(2);
    expect(jalan({ HC_MEDIA_ACL_USER: "tidak-ada-user-ini" }).status).toBe(1);
  });
});

// ── S2a di namespace: sumber bind (FSROOT) ≠ store → lewati. bwrap = mount namespace tanpa root. ──
const bwrapOk =
  alasanLewati === null && spawnSync("bwrap", ["--dev-bind", "/", "/", "--", "true"]).status === 0;
describe.skipIf(!bwrapOk)("FSROOT bind (bwrap; dilewati bila bwrap/userns tidak tersedia)", () => {
  // Di user namespace bwrap uid lain tidak terpetakan: pakai user sendiri untuk entri ACL.
  const aku = os.userInfo().username;
  beforeEach(() => {
    base = mkdtempSync(path.join(TMP, "hc-acl-bw-"));
    D = path.join(base, "native-inputs");
    S = path.join(base, "state");
    mkdirSync(D, { mode: 0o700 });
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
  const dalam = (sumberBind: string) =>
    spawnSync("bwrap", ["--dev-bind", "/", "/", "--bind", sumberBind, D, "--", "bash", SKRIP, D], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HC_MEDIA_ACL_USER: aku, STATE_DIRECTORY: S, HC_MEDIA_ACL_JEDA: "0", HC_MEDIA_ACL_SUMBER: D } as unknown as NodeJS.ProcessEnv,
    });

  it("bind dari target symlink (seperti BindPaths= men-chase) → PERINGATAN, target tidak disentuh", () => {
    const luar = path.join(base, "luar");
    mkdirSync(luar, { mode: 0o700 });
    symlinkSync(luar, path.join(base, "tautan"));
    const r = dalam(path.join(base, "tautan"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/PERINGATAN: lewati .*sumber bind = .*luar/);
    expect(spawnSync("getfacl", ["-p", "-c", luar], { encoding: "utf8" }).stdout).not.toMatch(new RegExp(`^user:${aku}:`, "m"));
  });

  it("bind dari store sendiri → dinormalkan", () => {
    const r = dalam(D);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/dinormalkan: semua/);
  });
});
