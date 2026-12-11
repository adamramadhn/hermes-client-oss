/**
 * Unit systemd T5 (deploy/systemd): `systemd-analyze verify` tanpa root (deploy/periksa-unit.sh,
 * dilewati bila systemd-analyze tidak ada) dan invarian keamanan yang tidak boleh hilang diam-diam
 * saat unit diedit.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const PWA = read("deploy/systemd/hermes-client.service");
const BUILD = read("deploy/systemd/hermes-client-build@.service");
const hasAnalyze = spawnSync("systemd-analyze", ["--version"]).status === 0;

/** Nilai kunci [Service] (baris terakhir menang, seperti systemd untuk kunci tunggal). */
function keys(unit: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const line of unit.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith("[")) continue;
    const i = t.indexOf("=");
    const k = t.slice(0, i);
    m.set(k, [...(m.get(k) ?? []), t.slice(i + 1)]);
  }
  return m;
}
const last = (m: Map<string, string[]>, k: string) => m.get(k)?.at(-1);

describe("unit T5", () => {
  it.skipIf(!hasAnalyze)("systemd-analyze verify bersih", () => {
    const r = spawnSync("sh", [path.join(ROOT, "deploy", "periksa-unit.sh")], { encoding: "utf8" });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  });

  for (const [name, unit, user] of [
    ["hermes-client.service", PWA, "hermes-pwa"],
    ["hermes-client-build@.service", BUILD, "hermes-build"],
  ] as const) {
    it(`${name}: user non-root tetap, tanpa kapabilitas, sandbox inti`, () => {
      const k = keys(unit);
      expect(last(k, "User")).toBe(user);
      expect(last(k, "Group")).toBe(user);
      expect(k.has("DynamicUser")).toBe(false); // uid harus stabil (uidPwa, A1)
      expect(last(k, "CapabilityBoundingSet")).toBe("");
      expect(last(k, "AmbientCapabilities")).toBe("");
      for (const [key, val] of [
        ["NoNewPrivileges", "yes"],
        ["ProtectSystem", "strict"],
        ["PrivateTmp", "yes"],
        ["PrivateDevices", "yes"],
        ["RestrictSUIDSGID", "yes"],
        ["RestrictNamespaces", "yes"],
        ["SystemCallFilter", "@system-service"],
        ["RestrictAddressFamilies", "AF_UNIX AF_INET AF_INET6 AF_NETLINK"],
      ]) {
        expect(last(k, key), `${name} ${key}`).toBe(val);
      }
      expect(["yes", "tmpfs"]).toContain(last(k, "ProtectHome"));
      expect(k.has("ReadWritePaths")).toBe(false); // satu-satunya tempat tulis = StateDirectory
      expect(last(k, "StateDirectoryMode")).toBe("0700");
      expect((k.get("IPAddressDeny") ?? []).join(" ")).toMatch(/link-local/);
      const inacc = (k.get("InaccessiblePaths") ?? []).join(" ");
      expect(inacc).toContain("-/etc/hermes-client");
      expect(last(k, "TemporaryFileSystem")).toBe("/opt:ro");
    });
  }

  it("PWA: port 3900 loopback, rahasia dari EnvironmentFile milik root, vault di StateDirectory", () => {
    const k = keys(PWA);
    expect(last(k, "ExecStart")).toMatch(/next start -p 3900 -H 127\.0\.0\.1$/);
    expect(last(k, "EnvironmentFile")).toBe("/etc/hermes-client/env");
    expect(k.has("LoadCredential")).toBe(false);
    const envs = (k.get("Environment") ?? []).join(" ");
    expect(envs).toContain("HERMES_HOME=/var/lib/hermes-pwa");
    expect(envs).toContain("T3_STATUS=off"); // state T3 milik root tak terjangkau
    // media: env eksplisit = TARGET bind read-only (lihat tes media di bawah)
    expect(envs).toContain("HERMES_MEDIA_ROOT=/opt/hermes-media");
    expect(last(k, "StateDirectory")).toBe("hermes-pwa");
    expect(last(k, "WorkingDirectory")).toBe("/opt/hermes-client");
    // Hanya kode PWA dan runtime yang terlihat dari /opt; tidak ada direktori build/slot.
    expect(k.get("BindReadOnlyPaths")).toEqual([
      "/opt/hermes-client",
      "-/opt/node-26",
      "-/root/.hermes/cache/documents/native-inputs:/opt/hermes-media",
    ]);
    expect((k.get("InaccessiblePaths") ?? []).join(" ")).toContain("-/var/lib/hermes-build");
  });

  it("PWA media (K3): target bind di luar /root, /home, /run/user (tmpfs ProtectHome) dan = HERMES_MEDIA_ROOT", () => {
    const k = keys(PWA);
    // ProtectHome=tmpfs membuat /root tmpfs 0700 milik root di namespace unit: bind di bawahnya tak
    // pernah terjangkau hermes-pwa (diamati di produksi). /root tetap tertutup, jadi tmpfs dipertahankan.
    expect(last(k, "ProtectHome")).toBe("tmpfs");
    const envs = (k.get("Environment") ?? []).join(" ");
    const mediaEnv = [...envs.matchAll(/(?:^|\s)HERMES_MEDIA_ROOT=(\S+)/g)].map((m) => m[1]);
    expect(mediaEnv).toHaveLength(1);
    const binds = (k.get("BindReadOnlyPaths") ?? []).flatMap((v) => v.split(/\s+/));
    const target = (b: string) => {
      const [src, dst] = b.replace(/^-/, "").split(":");
      return dst ?? src;
    };
    const media = binds.filter((b) => b.replace(/^-/, "").startsWith("/root/.hermes/cache/documents/native-inputs"));
    expect(media).toHaveLength(1);
    const t = target(media[0]);
    expect(t).toBe(mediaEnv[0]);
    for (const tertutup of ["/root", "/home", "/run/user"]) {
      expect(t === tertutup || t.startsWith(`${tertutup}/`), `${t} di bawah ${tertutup}`).toBe(false);
    }
    // Di dalam tmpfs /opt yang sudah ada (titik mount dibuat systemd 0755), bukan path host lain.
    expect(last(k, "TemporaryFileSystem")).toBe("/opt:ro");
    expect(t.startsWith("/opt/")).toBe(true);
    // Tidak ada bind lain yang targetnya di bawah home yang ditutup tmpfs.
    for (const b of binds) {
      expect(/^\/(root|home|run\/user)(\/|$)/.test(target(b)), b).toBe(false);
    }
  });

  it("build: tanpa rahasia/vault PWA, keluaran hanya di StateDirectory, skrip milik root", () => {
    const k = keys(BUILD);
    expect(last(k, "ExecStart")).toBe("/usr/local/lib/hermes-client/hc-build.sh %i");
    expect(last(k, "Type")).toBe("oneshot");
    expect(k.has("EnvironmentFile")).toBe(false);
    expect((k.get("InaccessiblePaths") ?? []).join(" ")).toContain("-/var/lib/hermes-pwa");
    expect(k.has("BindReadOnlyPaths")).toBe(false);
    expect(last(k, "KillMode")).toBe("control-group"); // hc-siapkan mensyaratkan tak ada proses tersisa
  });

  it("sysusers: dua user sistem tanpa keanggotaan silang", () => {
    const conf = read("deploy/sysusers.d/hermes-client.conf")
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith("#"));
    expect(conf.map((l) => l.split(/\s+/).slice(0, 2).join(" "))).toEqual(["u hermes-pwa", "u hermes-build"]);
    expect(conf.some((l) => l.startsWith("m "))).toBe(false);
  });
});
