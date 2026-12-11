import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_HERMES_HOME, HermesHomeError, hermesHome, vaultDir } from "@/lib/vault/paths";

/**
 * T5: unit non-root memasang HERMES_HOME=/var/lib/hermes-pwa. SATU sumber path vault (review T5a S2):
 * semua pembaca/penulis lewat vaultDir(); HERMES_HOME tidak sah melempar, bukan path relatif cwd.
 */
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("hermesHome / vaultDir", () => {
  it("bawaan /root/.hermes (tata letak lama; juga deploy di bawah unit root lama), HERMES_HOME menimpa", () => {
    expect(hermesHome({})).toBe(DEFAULT_HERMES_HOME);
    expect(vaultDir({})).toBe("/root/.hermes/vault");
    expect(vaultDir({ HERMES_HOME: "/var/lib/hermes-pwa" })).toBe("/var/lib/hermes-pwa/vault");
    expect(vaultDir({ HERMES_HOME: "  /var/lib/hermes-pwa/ \n" })).toBe("/var/lib/hermes-pwa/vault");
    expect(vaultDir({ HERMES_HOME: "/var/lib//hermes-pwa/./" })).toBe("/var/lib/hermes-pwa/vault");
  });

  it("kosong/spasi saja = tidak di-set (bukan path relatif di bawah cwd)", () => {
    expect(vaultDir({ HERMES_HOME: "" })).toBe("/root/.hermes/vault");
    expect(vaultDir({ HERMES_HOME: "   " })).toBe("/root/.hermes/vault");
  });

  it("tidak absolut, segmen '..', atau NUL → melempar", () => {
    for (const bad of ["relatif", "./x", "/var/lib/../root", "/a/..", "../x", "/a\0b"]) {
      expect(() => vaultDir({ HERMES_HOME: bad }), bad).toThrow(HermesHomeError);
    }
    expect(vaultDir({ HERMES_HOME: "/a/..b/c" })).toBe("/a/..b/c/vault"); // nama berawalan '..' sah
  });

  it("link T3, token widget, dan token link T3 mengikuti HERMES_HOME, dihitung per panggilan", async () => {
    vi.stubEnv("WIDGET_TOKEN_FILE", "");
    vi.stubEnv("T3_LINK_TOKEN_FILE", "");
    const links = await import("@/lib/t3/links");
    const widget = await import("@/lib/widget/auth");
    const linkAuth = await import("@/lib/t3/link-auth");
    vi.stubEnv("HERMES_HOME", "/var/lib/hermes-pwa");
    expect(links.t3LinksPath()).toBe("/var/lib/hermes-pwa/vault/pwa-t3-links.json");
    expect(widget.defaultWidgetTokenFile()).toBe("/var/lib/hermes-pwa/vault/pwa-widget-token");
    expect(linkAuth.defaultT3LinkTokenFile()).toBe("/var/lib/hermes-pwa/vault/t3-link-token");
    vi.stubEnv("HERMES_HOME", "");
    expect(links.t3LinksPath()).toBe("/root/.hermes/vault/pwa-t3-links.json");
  });

  it("HERMES_HOME tidak sah: import tidak meledak; token widget = null; pemantau & status push nonaktif", async () => {
    vi.stubEnv("HERMES_HOME", "relatif");
    const widget = await import("@/lib/widget/auth");
    expect(await widget.readWidgetToken()).toBeNull();
    vi.stubEnv("T3_LINK_TOKEN_FILE", "");
    const linkAuth = await import("@/lib/t3/link-auth");
    expect(await linkAuth.readT3LinkToken()).toBeNull();
    const { watchConfigFromEnv } = await import("@/lib/ledger-push/config");
    expect(watchConfigFromEnv({ HERMES_HOME: "relatif" } as unknown as NodeJS.ProcessEnv)).toEqual({
      ok: false,
      alasan: expect.stringMatching(/HERMES_HOME tidak sah/),
    });
    const { currentPushStatus } = await import("@/lib/ledger-push/status");
    const st = await currentPushStatus({ HERMES_HOME: "relatif" } as unknown as NodeJS.ProcessEnv);
    expect(st.status).toBe("down");
    expect(st.ringkas).toMatch(/HERMES_HOME tidak sah/);
  });

  it("tidak ada kode server lain yang membaca HERMES_HOME atau hardcode vault lama", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = path.join(d, name);
        if (statSync(p).isDirectory()) {
          if (name !== "__tests__") walk(p);
        } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const src = readFileSync(p, "utf8");
          if (/env\.HERMES_HOME|env\["HERMES_HOME"\]|\/root\/\.hermes\/vault|"\/root\/\.hermes"/.test(src)) hits.push(path.relative(root, p));
        }
      }
    };
    walk(root);
    // paths.ts: satu-satunya sumber; classify.ts: denylist lexical lokasi lama.
    expect(hits.sort()).toEqual(["lib/artifact/classify.ts", "lib/vault/paths.ts"]);
  });
});

describe("link T3: tulis atomik, vault 0700 (review T5a S3)", () => {
  it("target berupa symlink DIGANTI (bukan diikuti); berkas sasaran symlink tidak berubah", async () => {
    const home = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-links-"));
    try {
      const vault = path.join(home, "vault");
      mkdirSync(vault, { mode: 0o700 });
      const luar = path.join(home, "luar.json");
      writeFileSync(luar, "JANGAN-DITIMPA\n", { mode: 0o644 });
      symlinkSync(luar, path.join(vault, "pwa-t3-links.json"));
      vi.stubEnv("HERMES_HOME", home);
      const { addLink } = await import("@/lib/t3/links");
      await addLink("s1", "00000000-0000-4000-8000-000000000001");
      expect(readFileSync(luar, "utf8")).toBe("JANGAN-DITIMPA\n");
      const st = lstatSync(path.join(vault, "pwa-t3-links.json"));
      expect(st.isSymbolicLink()).toBe(false);
      expect(st.mode & 0o777).toBe(0o600);
      expect(readdirSync(vault)).toEqual(["pwa-t3-links.json"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("dir vault yang sudah ada dipaksa 0700; berkas lama 0644 diganti 0600; tanpa sisa tmp", async () => {
    const home = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-links-"));
    try {
      const vault = path.join(home, "vault");
      mkdirSync(vault, { mode: 0o755 });
      chmodSync(vault, 0o755);
      writeFileSync(path.join(vault, "pwa-t3-links.json"), '{"version":1,"links":[]}\n', { mode: 0o644 });
      chmodSync(path.join(vault, "pwa-t3-links.json"), 0o644);
      vi.stubEnv("HERMES_HOME", home);
      const { addLink } = await import("@/lib/t3/links");
      const id = "00000000-0000-4000-8000-000000000001";
      await Promise.all([addLink("s1", id), addLink("s2", id)]);
      expect(statSync(vault).mode & 0o777).toBe(0o700);
      expect(statSync(path.join(vault, "pwa-t3-links.json")).mode & 0o777).toBe(0o600);
      expect(readdirSync(vault)).toEqual(["pwa-t3-links.json"]);
      const saved = JSON.parse(readFileSync(path.join(vault, "pwa-t3-links.json"), "utf8")) as { links: unknown[] };
      expect(saved.links.length).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
