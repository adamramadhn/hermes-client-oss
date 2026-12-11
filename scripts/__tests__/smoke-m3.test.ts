// scripts/smoke-m3.sh sesudah MG: JWT Access dari env CF_JWT dikirim sebagai header
// Cf-Access-Jwt-Assertion lewat berkas (bukan argv), divalidasi bentuknya, dan skrip
// berhenti dengan petunjuk bila /api/gw/sessions ditolak autentikasi.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "smoke-m3.sh");
const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6Im9AeC5pZCJ9.c2lnbmF0dXJl";
const ENV: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp" };

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

/**
 * Server palsu: health 200; /api/gw/sessions 200 hanya bila `jwtSah` dikirim di
 * Cf-Access-Jwt-Assertion, selain itu 401 (seperti PWA sesudah MG). Catat header.
 */
async function serverPalsu(jwtSah?: string): Promise<{ base: string; seen: { url: string; headers: IncomingHttpHeaders }[] }> {
  const seen: { url: string; headers: IncomingHttpHeaders }[] = [];
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    if (req.url === "/api/gw/health") {
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true}');
      return;
    }
    if (jwtSah && req.url === "/api/gw/sessions" && req.headers["cf-access-jwt-assertion"] === jwtSah) {
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true,"sessions":[]}');
      return;
    }
    res.statusCode = 401;
    res.end('{"ok":false}');
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
}

function jalankan(base: string, env: Record<string, string>, opsi: string[] = []): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn("bash", [SCRIPT, ...opsi, base], { env: { ...ENV, ...env } as NodeJS.ProcessEnv });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

describe("smoke-m3.sh: CF_JWT", () => {
  it("CF_JWT bukan JWT (newline / spasi / header sisipan) → exit 2 tanpa permintaan", () => {
    for (const bad of [`${JWT}\nX-Evil: 1`, "a.b", "a b.c.d", `${JWT}\r`]) {
      const r = spawnSync("bash", [SCRIPT, "http://127.0.0.1:9"], { env: { ...ENV, CF_JWT: bad }, encoding: "utf8" });
      expect(r.status, JSON.stringify(bad)).toBe(2);
      expect(r.stderr).toContain("CF_JWT bukan JWT");
      expect(r.stdout + r.stderr).not.toContain("X-Evil");
    }
  });

  it("JWT tidak pernah muncul di argv: hanya ditulis lewat printf builtin ke berkas header", () => {
    const src = readFileSync(SCRIPT, "utf8");
    const pakai = src.split("\n").filter((l) => l.includes("$CF_JWT") && !l.trimStart().startsWith("#"));
    expect(pakai).toHaveLength(3);
    expect(pakai[0]).toMatch(/^\s*if \[\[ ! "\$CF_JWT" =~/);
    expect(pakai[1]).toMatch(/^\s*printf 'Cf-Access-Jwt-Assertion: %s\\n' "\$CF_JWT" > "\$HDR"$/);
    expect(pakai[2]).toMatch(/^\s*printf 'Cookie: CF_Authorization=%s\\n' "\$CF_JWT" >> "\$HDR"$/);
    expect(src).toMatch(/c\(\) \{ curl -s -H @"\$HDR" "\$@"; \}/);
  });

  it("dengan CF_JWT: header Cf-Access-Jwt-Assertion terkirim; 401 → berhenti dengan petunjuk", async () => {
    const { base, seen } = await serverPalsu();
    const r = await jalankan(base, { CF_JWT: JWT });
    expect(r.code).toBe(1);
    expect(r.err).toContain("HTTP 401");
    const sesi = seen.find((s) => s.url === "/api/gw/sessions");
    expect(sesi?.headers["cf-access-jwt-assertion"]).toBe(JWT);
    expect(r.out + r.err).not.toContain(JWT);
  });

  it("tanpa CF_JWT: catatan di stderr, tanpa header, 401 → berhenti", async () => {
    const { base, seen } = await serverPalsu();
    const r = await jalankan(base, {});
    expect(r.code).toBe(1);
    expect(r.err).toContain("CF_JWT kosong");
    expect(seen.every((s) => s.headers["cf-access-jwt-assertion"] === undefined)).toBe(true);
  });

  it("contoh pemakaian tidak menaruh JWT di riwayat shell", () => {
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).toContain("read -rs CF_JWT; export CF_JWT");
    expect(src).not.toMatch(/^#\s+CF_JWT=<jwt> /m);
  });

  it("tidak mewajibkan GATEWAY_TOKEN dan tidak membaca .env.local", () => {
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).not.toMatch(/GATEWAY_TOKEN:\?/);
    expect(src).not.toMatch(/source /);
  });

  it.each([
    "http://example.com",
    "http://10.0.0.5:3900",
    "http://127.0.0.1.evil.id:3900",
    "http://localhost@evil.id",
    "http://127.0.0.1:3900/x",
    "ftp://127.0.0.1",
    "https://host/path",
    "127.0.0.1:3900",
  ])("base-url %s ditolak (exit 2) sebelum JWT dipakai", (base) => {
    const r = spawnSync("bash", [SCRIPT, base], { env: { ...ENV, CF_JWT: JWT }, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("base-url ditolak");
  });

  it.each(["http://127.0.0.1:3900", "http://localhost", "http://[::1]:3900/", "https://pwa.contoh.id", "https://pwa.contoh.id:8443/"])(
    "base-url %s diterima (berhenti di validasi CF_JWT, bukan base-url)",
    (base) => {
      const r = spawnSync("bash", [SCRIPT, base], { env: { ...ENV, CF_JWT: "bukan-jwt" }, encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("CF_JWT bukan JWT");
    }
  );

  it("--akses: JWT diterima → exit 0 'AKSES OK', tanpa membuat sesi", async () => {
    const { base, seen } = await serverPalsu(JWT);
    const r = await jalankan(base, { CF_JWT: JWT }, ["--akses"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("AKSES OK");
    expect(seen.map((s) => s.url)).toEqual(["/api/gw/health", "/api/gw/sessions"]);
    expect(r.out + r.err).not.toContain(JWT);
  });

  it("--akses: JWT ditolak (AUD salah) → exit 1", async () => {
    const { base } = await serverPalsu(JWT);
    const r = await jalankan(base, { CF_JWT: "aaa.bbb.ccc" }, ["--akses"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("HTTP 401");
  });
});
