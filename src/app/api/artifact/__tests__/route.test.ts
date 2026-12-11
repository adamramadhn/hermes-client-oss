import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/artifact/route";
import { realPathDenied } from "@/lib/artifact/realpath-guard";

/**
 * T5: viewer artifact berjalan dengan hak user PWA. Path NYATA (setelah symlink) ke vault PWA,
 * /proc, /sys, /dev, /run/credentials, dan nama yang di-denylist classify ditolak 403.
 */
let dir: string;
let home: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-artifact-"));
  home = path.join(dir, "home");
  mkdirSync(path.join(home, "vault", "pwa-secrets"), { recursive: true });
  writeFileSync(path.join(home, "vault", "pwa-widget-token"), "rahasia-widget\n");
  writeFileSync(path.join(home, "vault", "pwa-secrets", "api-key"), "rahasia-api\n");
  mkdirSync(path.join(dir, "out"));
  writeFileSync(path.join(dir, "out", "laporan.md"), "# halo\n");
  writeFileSync(path.join(dir, "out", ".env.local"), "TOKEN=x\n");
  symlinkSync(path.join(home, "vault", "pwa-widget-token"), path.join(dir, "out", "token.txt"));
  symlinkSync(path.join(home, "vault", "pwa-secrets"), path.join(dir, "out", "rahasia"));
  symlinkSync(path.join(dir, "out", ".env.local"), path.join(dir, "out", "env.txt"));
  symlinkSync("/proc/self/status", path.join(dir, "out", "status.txt"));
  symlinkSync(home, path.join(dir, "home-link"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

async function get(p: string): Promise<{ status: number; body: { ok: boolean; content?: string; reason?: string } }> {
  const res = await GET(new NextRequest(`http://localhost/api/artifact?path=${encodeURIComponent(p)}`));
  return { status: res.status, body: (await res.json()) as { ok: boolean; content?: string; reason?: string } };
}

describe("GET /api/artifact — penjaga path nyata (T5)", () => {
  it("berkas biasa tetap bisa dipreview", async () => {
    vi.stubEnv("HERMES_HOME", home);
    const r = await get(path.join(dir, "out", "laporan.md"));
    expect(r.status).toBe(200);
    expect(r.body.content).toBe("# halo\n");
  });

  it("vault PWA ditolak: langsung, lewat symlink berkas, lewat symlink direktori", async () => {
    vi.stubEnv("HERMES_HOME", home);
    for (const p of [
      path.join(home, "vault", "pwa-widget-token"),
      path.join(dir, "out", "token.txt"),
      path.join(dir, "out", "rahasia", "api-key"),
      path.join(dir, "home-link", "vault", "pwa-secrets", "api-key"),
    ]) {
      const r = await get(p);
      expect(r.status, p).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain("rahasia");
    }
  });

  it("vault yang dicapai lewat HERMES_HOME berupa symlink tetap ditolak", async () => {
    vi.stubEnv("HERMES_HOME", path.join(dir, "home-link"));
    const r = await get(path.join(home, "vault", "pwa-widget-token"));
    expect(r.status).toBe(403);
  });

  it("symlink ke nama yang di-denylist (.env*) dan ke /proc ditolak", async () => {
    vi.stubEnv("HERMES_HOME", home);
    expect((await get(path.join(dir, "out", "env.txt"))).status).toBe(403);
    expect((await get(path.join(dir, "out", "status.txt"))).status).toBe(403);
    expect((await get("/proc/self/status")).status).toBe(403);
  });

  it("path yang tidak ada tetap 404", async () => {
    vi.stubEnv("HERMES_HOME", home);
    expect((await get(path.join(dir, "out", "tidak-ada.md"))).status).toBe(404);
  });
});

describe("realPathDenied", () => {
  it("prefix sistem dan vault; bukan sekadar awalan string", () => {
    const vault = ["/var/lib/hermes-pwa/vault"];
    expect(realPathDenied("/proc/1/environ", vault)).toBe(true);
    expect(realPathDenied("/sys/kernel/x", vault)).toBe(true);
    expect(realPathDenied("/dev/shm/x.txt", vault)).toBe(true);
    expect(realPathDenied("/run/credentials/hermes-client.service/x", vault)).toBe(true);
    expect(realPathDenied("/var/lib/hermes-pwa/vault", vault)).toBe(true);
    expect(realPathDenied("/var/lib/hermes-pwa/vault/pwa-push-subs.json", vault)).toBe(true);
    expect(realPathDenied("/var/lib/hermes-pwa/vault-lain/a.md", vault)).toBe(false);
    expect(realPathDenied("/procfs/a.md", vault)).toBe(false);
    expect(realPathDenied("/var/lib/hermes-pwa/media/a.png", vault)).toBe(false);
    expect(realPathDenied("relatif.md", vault)).toBe(true);
    expect(realPathDenied("/a\0b", vault)).toBe(true);
    expect(realPathDenied("/a.md", ["", "/"])).toBe(false);
  });
});
