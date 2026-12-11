/**
 * R1 opsi (a): deploy/nft/hc-t5-build.nft, scripts/t5-nft-muat.sh, deploy/systemd/hc-t5-nft.service.
 * Invarian aturan; pemuat diuji dengan shim `nft`/`ss` (HC_NFT/HC_SS); unit diverifikasi
 * `systemd-analyze verify` (bila ada). `nft -c -f` (validasi kernel) hanya bila hak netlink tersedia:
 * di sandbox agent dan runner CI dilewati; operator WAJIB menjalankannya di host (lewat pemuat).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const F = path.join(ROOT, "deploy", "nft", "hc-t5-build.nft");
const MUAT = path.join(ROOT, "scripts", "t5-nft-muat.sh");
const UNIT = path.join(ROOT, "deploy", "systemd", "hc-t5-nft.service");
const DROPIN = path.join(ROOT, "deploy", "systemd", "hermes-client-build@.service.d", "20-hc-t5-nft.conf");
const BUILD_UNIT = path.join(ROOT, "deploy", "systemd", "hermes-client-build@.service");
const RULES = readFileSync(F, "utf8");
const lines = RULES.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const nftOk = spawnSync("nft", ["-c", "-f", F]).status === 0;
const hasAnalyze = spawnSync("systemd-analyze", ["--version"]).status === 0;

/** Isi chain bernama (baris di antara `chain <nama> {` dan `}` penutupnya). */
function chain(name: string): string[] {
  const start = lines.indexOf(`chain ${name} {`);
  expect(start, `chain ${name}`).toBeGreaterThanOrEqual(0);
  const out: string[] = [];
  for (let i = start + 1; i < lines.length && lines[i] !== "}"; i++) out.push(lines[i]);
  return out;
}

describe("deploy/nft/hc-t5-build.nft", () => {
  it("idempoten: tabel dibuat lalu dihapus sebelum didefinisikan ulang", () => {
    expect(lines.slice(0, 3)).toEqual(["table inet hc_t5_build", "delete table inet hc_t5_build", "table inet hc_t5_build {"]);
  });

  it("N1: tanpa `skuid !=`; chain hook hanya melompat ke `build` untuk hermes-build", () => {
    expect(RULES).not.toMatch(/skuid\s*!=/);
    expect(chain("keluar")).toEqual([
      "type filter hook output priority 0; policy accept;",
      'meta skuid "hermes-build" jump build',
    ]);
    // chain `build` bukan chain hook: paket lain tak pernah masuk
    expect(chain("build").some((l) => l.startsWith("type "))).toBe(false);
    expect(lines.indexOf("chain build {")).toBeLessThan(lines.indexOf("chain keluar {"));
  });

  it("urutan di chain build: DNS → loopback terbatas → tolak lokal/privat (TCP+UDP)", () => {
    const b = chain("build");
    expect(b).toEqual([
      "ip daddr 127.0.0.53 meta l4proto { tcp, udp } th dport 53 accept",
      "ip daddr 127.0.0.0/8 tcp dport @host_ephemeral reject with tcp reset",
      "ip6 daddr ::1 tcp dport @host_ephemeral reject with tcp reset",
      "ip daddr 127.0.0.0/8 tcp dport { 3940-3949, 32768-60999 } accept",
      "ip6 daddr ::1 tcp dport { 3940-3949, 32768-60999 } accept",
      "fib daddr type local reject",
      "ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 100.64.0.0/10 } reject",
      "ip6 daddr { fc00::/7, fe80::/10 } reject",
    ]);
    // aturan tolak tidak dibatasi protokol (kecuali yang memang TCP): UDP ke lokal/privat ikut tertolak
    for (const l of b.slice(5)) expect(l).not.toMatch(/\b(tcp|udp)\b/);
  });

  it.skipIf(!nftOk)("nft -c -f lolos (validasi kernel tanpa memuat)", () => {
    const r = spawnSync("nft", ["-c", "-f", F], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });
});

describe("scripts/t5-nft-muat.sh (shim nft/ss)", () => {
  function setup(nftExit = 0, nftCheckExit = 0) {
    const d = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-nft-"));
    mkdirSync(path.join(d, "bin"));
    const log = path.join(d, "nft.log");
    writeFileSync(
      path.join(d, "bin", "nft"),
      `#!/bin/sh\necho "$*" >> ${log}\n[ "$1" = -c ] && { cp "$3" ${log}.tx; exit ${nftCheckExit}; }\nexit ${nftExit}\n`
    );
    writeFileSync(
      path.join(d, "bin", "ss"),
      "#!/bin/sh\nprintf '%s\\n' 'LISTEN 0 4096 127.0.0.1:51763 0.0.0.0:*' 'LISTEN 0 511 127.0.0.1:3900 0.0.0.0:*' 'LISTEN 0 128 [::]:40001 [::]:*' 'LISTEN 0 128 0.0.0.0:32768 0.0.0.0:*' 'LISTEN 0 128 *:61000 *:*' 'LISTEN 0 128 127.0.0.1:51763 0.0.0.0:*' 'LISTEN 0 511 127.0.0.1:3941 0.0.0.0:*' 'LISTEN 0 511 127.0.0.1:3950 0.0.0.0:*'\n"
    );
    chmodSync(path.join(d, "bin", "nft"), 0o755);
    chmodSync(path.join(d, "bin", "ss"), 0o755);
    const run = (file = F) => {
      const r = spawnSync("bash", [MUAT, file], {
        env: { PATH: process.env.PATH ?? "", HC_NFT: path.join(d, "bin", "nft"), HC_SS: path.join(d, "bin", "ss") } as unknown as NodeJS.ProcessEnv,
        encoding: "utf8",
      });
      const baca = (f: string) => {
        try {
          return readFileSync(f, "utf8");
        } catch {
          return "";
        }
      };
      return { status: r.status, out: `${r.stdout}${r.stderr}`, log: baca(log), tx: baca(`${log}.tx`) };
    };
    return { d, run };
  }

  it("SATU transaksi (aturan + isi set) dicek lalu dimuat; set = listener host di 3940–3949 dan 32768–60999", () => {
    const { d, run } = setup();
    try {
      const r = run();
      expect(r.status, r.out).toBe(0);
      const calls = r.log.trim().split("\n");
      expect(calls).toHaveLength(2); // tidak ada `add element` terpisah: tanpa jeda set kosong
      const [cek, muat] = calls;
      expect(cek).toMatch(/^-c -f \S+hc-t5-nft\.\w+$/);
      expect(muat).toBe(cek.replace(/^-c /, ""));
      expect(r.tx).toBe(`${RULES}add element inet hc_t5_build host_ephemeral { 3941,32768,40001,51763 }\n`);
      expect(r.out).toContain("ditolak untuk hermes-build: 3941,32768,40001,51763");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("validasi `nft -c` gagal → tidak ada yang dimuat, exit ≠ 0", () => {
    const { d, run } = setup(0, 1);
    try {
      const r = run();
      expect(r.status).not.toBe(0);
      expect(r.log.trim().split("\n")).toHaveLength(1); // hanya `-c`: aturan lama tetap utuh
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("berkas aturan tidak ada → exit ≠ 0 tanpa memanggil nft", () => {
    const { d, run } = setup();
    try {
      const r = run(path.join(d, "tidak-ada.nft"));
      expect(r.status).not.toBe(0);
      expect(r.log).toBe("");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("deploy/systemd/hc-t5-nft.service", () => {
  it("drop-in build: Requires/After hc-t5-nft + ExecStartPre=+ pemuat", () => {
    const d = readFileSync(DROPIN, "utf8");
    expect(d).toMatch(/^Requires=hc-t5-nft\.service$/m);
    expect(d).toMatch(/^After=hc-t5-nft\.service$/m);
    expect(d).toMatch(/^ExecStartPre=\+\/usr\/local\/lib\/hermes-client\/t5-nft-muat\.sh \/usr\/local\/lib\/hermes-client\/hc-t5-build\.nft$/m);
  });

  it("oneshot persisten: RemainAfterExit, WantedBy multi-user, ExecReload pemuat, ExecStop toleran, PartOf nftables", () => {
    const u = readFileSync(UNIT, "utf8");
    expect(u).toMatch(/^ExecReload=\/usr\/local\/lib\/hermes-client\/t5-nft-muat\.sh \/usr\/local\/lib\/hermes-client\/hc-t5-build\.nft$/m);
    expect(u).toMatch(/^PartOf=nftables\.service$/m);
    expect(u).toMatch(/^Type=oneshot$/m);
    expect(u).toMatch(/^RemainAfterExit=yes$/m);
    expect(u).toMatch(/^WantedBy=multi-user\.target$/m);
    expect(u).toMatch(/^ExecStart=\/usr\/local\/lib\/hermes-client\/t5-nft-muat\.sh \/usr\/local\/lib\/hermes-client\/hc-t5-build\.nft$/m);
    expect(u).toMatch(/^ExecStop=-\/usr\/sbin\/nft delete table inet hc_t5_build$/m);
  });

  it.skipIf(!hasAnalyze)("systemd-analyze verify bersih", () => {
    const r = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-nftu-"));
    try {
      mkdirSync(path.join(r, "etc/systemd/system/hermes-client-build@.service.d"), { recursive: true });
      writeFileSync(path.join(r, "etc/systemd/system/hermes-client-build@.service"), readFileSync(BUILD_UNIT));
      writeFileSync(path.join(r, "etc/systemd/system/hermes-client-build@.service.d/20-hc-t5-nft.conf"), readFileSync(DROPIN));
      mkdirSync(path.join(r, "usr/local/lib/hermes-client"), { recursive: true });
      mkdirSync(path.join(r, "usr/sbin"), { recursive: true });
      writeFileSync(path.join(r, "etc/systemd/system/hc-t5-nft.service"), readFileSync(UNIT));
      for (const f of ["usr/local/lib/hermes-client/t5-nft-muat.sh", "usr/local/lib/hermes-client/hc-build.sh", "usr/sbin/nft"]) {
        writeFileSync(path.join(r, f), "#!/bin/sh\n");
        chmodSync(path.join(r, f), 0o755);
      }
      const v = spawnSync(
        "systemd-analyze",
        ["verify", `--root=${r}`, "--man=no", "--generators=no", "--recursive-errors=no", "hc-t5-nft.service", "hermes-client-build@0123456789abcdef0123456789abcdef01234567.service"],
        { encoding: "utf8" }
      );
      expect(v.status, v.stderr).toBe(0);
      expect(`${v.stdout}${v.stderr}`.trim()).toBe("");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
});
