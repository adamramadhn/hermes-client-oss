import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { NextRequest } from "next/server";

import { guardRequest } from "@/lib/access/guard";
import { aksesUntukPath, type AksesRute } from "@/lib/access/policy";
import { CF_HEADER, type CfAccessConfig } from "@/lib/ledger/cf-access";

const TEAM = "tim.cloudflareaccess.com";
const ORIGIN = `https://${TEAM}`;
const AUD = "aud-tag-mg";
const OWNER = "pemilik@contoh.id";
const PROD: CfAccessConfig = { nodeEnv: "production", teamDomain: TEAM, aud: AUD, ownerEmails: OWNER, devBypass: undefined };
const KOSONG: CfAccessConfig = { nodeEnv: "production", teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: undefined };

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwk: JWK;

beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey;
  jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  otherKey = (await generateKeyPair("RS256")).privateKey;
});

const jwks = () => createLocalJWKSet({ keys: [jwk] });
const sepi = () => {};

type Over = { iss?: string; aud?: string; exp?: number; email?: string | null; kid?: string };

async function sign(over: Over = {}, key: CryptoKey = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {};
  if (over.email !== null) claims.email = over.email ?? OWNER;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: over.kid ?? "k1" })
    .setIssuer(over.iss ?? ORIGIN)
    .setAudience([over.aud ?? AUD])
    .setIssuedAt(now - 10)
    .setExpirationTime(over.exp ?? now + 600)
    .sign(key);
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function klaimSah() {
  const now = Math.floor(Date.now() / 1000);
  return { iss: ORIGIN, aud: [AUD], email: OWNER, iat: now - 10, exp: now + 600 };
}

const hdr = (token?: string) => new Headers(token ? { [CF_HEADER]: token } : {});
const guard = (pathname: string, token?: string, access: CfAccessConfig = PROD) =>
  guardRequest(pathname, hdr(token), { access, jwks, cairnUrl: undefined, log: sepi });

async function statusDari(pathname: string, token?: string, access: CfAccessConfig = PROD) {
  const r = await guard(pathname, token, access);
  return r.ok ? 200 : r.response.status;
}

describe("verifikasi JWT Cloudflare Access untuk /api/gw/*", () => {
  const P = "/api/gw/chat";

  it("token sah + email di allowlist → lolos", async () => {
    const r = await guard(P, await sign());
    expect(r).toEqual({ ok: true, akses: "cf-access", actor: `owner:${OWNER}` });
  });

  it("header hilang / kosong → 401", async () => {
    expect(await statusDari(P)).toBe(401);
    expect((await guardRequest(P, new Headers({ [CF_HEADER]: "  " }), { access: PROD, jwks, log: sepi })).ok).toBe(false);
  });

  it("aud salah → 401", async () => {
    expect(await statusDari(P, await sign({ aud: "aud-lain" }))).toBe(401);
  });

  it("iss salah → 401", async () => {
    expect(await statusDari(P, await sign({ iss: "https://penyerang.cloudflareaccess.com" }))).toBe(401);
  });

  it("kedaluwarsa (di luar toleransi jam) → 401", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await statusDari(P, await sign({ exp: now - 120 }))).toBe(401);
  });

  it("alg none → 401", async () => {
    const token = `${b64({ alg: "none", kid: "k1", typ: "JWT" })}.${b64(klaimSah())}.`;
    expect(await statusDari(P, token)).toBe(401);
  });

  it("HS256 (alg confusion, kunci simetris) → 401", async () => {
    const secret = new TextEncoder().encode("rahasia-simetris-yang-cukup-panjang-32b");
    const token = await new SignJWT({ email: OWNER })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setIssuer(ORIGIN)
      .setAudience([AUD])
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(secret);
    expect(await statusDari(P, token)).toBe(401);
  });

  it("kid tak dikenal → 401", async () => {
    expect(await statusDari(P, await sign({ kid: "k-asing" }))).toBe(401);
  });

  it("ditandatangani kunci lain dengan kid sah → 401", async () => {
    expect(await statusDari(P, await sign({}, otherKey))).toBe(401);
  });

  it("token sampah → 401", async () => {
    expect(await statusDari(P, "bukan.jwt.sah")).toBe(401);
  });

  it("email di luar allowlist → 403 (pesan umum, bukan 'ledger')", async () => {
    const r = await guard(P, await sign({ email: "orang-lain@contoh.id" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(403);
    const body = await r.response.json();
    expect(body).toEqual({
      ok: false,
      reason: "akses ditolak: akun tidak diizinkan",
      error: { kind: "access", pesan: "akses ditolak: akun tidak diizinkan" },
    });
  });

  it("tanpa klaim email (service token) → 403", async () => {
    expect(await statusDari(P, await sign({ email: null }))).toBe(403);
  });

  it("konfigurasi hilang → 503 (gagal-tertutup), walau token tampak sah", async () => {
    expect(await statusDari(P, await sign(), KOSONG)).toBe(503);
    expect(await statusDari(P, undefined, KOSONG)).toBe(503);
    expect(await statusDari(P, await sign(), { ...PROD, ownerEmails: "" })).toBe(503);
    expect(await statusDari(P, await sign(), { ...PROD, ownerEmails: "*@contoh.id" })).toBe(503);
    expect(await statusDari(P, await sign(), { ...PROD, aud: " " })).toBe(503);
  });

  it("JWKS tak terjangkau → 503, bukan lolos", async () => {
    const r = await guardRequest(P, hdr(await sign()), {
      access: PROD,
      jwks: () => async () => {
        throw new TypeError("fetch failed");
      },
      log: sepi,
    });
    expect(r.ok ? 200 : r.response.status).toBe(503);
  });

  it("bypass dev tidak berlaku di production (NODE_ENV=production + LEDGER_DEV_BYPASS=1)", async () => {
    expect(await statusDari(P, undefined, { ...PROD, devBypass: "1" })).toBe(401);
  });

  it("bypass dev ditolak (503) bila env production ter-set", async () => {
    const dev: CfAccessConfig = { ...PROD, nodeEnv: "development", devBypass: "1" };
    expect(await statusDari(P, undefined, dev)).toBe(503);
  });

  it("bypass dev hanya dengan aturan yang sama dengan /api/ledger", async () => {
    const dev: CfAccessConfig = { nodeEnv: "development", devBypass: "1", teamDomain: undefined, aud: undefined, ownerEmails: undefined };
    const aman = { gatewayToken: undefined, uid: 1000, log: sepi };
    const ok = await guardRequest(P, hdr(), { access: dev, cairnUrl: "http://127.0.0.1:7421", ...aman });
    expect(ok.ok).toBe(true);
    const prodCairn = await guardRequest(P, hdr(), { access: dev, cairnUrl: "http://127.0.0.1:7420", ...aman });
    expect(prodCairn.ok).toBe(false);
  });

  describe("bypass dev di luar /api/ledger (MG-2 S1)", () => {
    const dev: CfAccessConfig = { nodeEnv: "development", devBypass: "1", teamDomain: undefined, aud: undefined, ownerEmails: undefined };
    const CAIRN_DEV = "http://127.0.0.1:7421";
    const NON_LEDGER = ["/api/gw/chat", "/api/gw/control", "/api/vault", "/api/artifact", "/s/abc", "/", "/API/ledger/overview"];

    async function coba(pathname: string, over: { gatewayToken?: string | undefined; uid?: number | undefined }) {
      const r = await guardRequest(pathname, hdr(), { access: dev, cairnUrl: CAIRN_DEV, log: sepi, gatewayToken: undefined, uid: 1000, ...over });
      return r.ok ? { status: 200, body: null } : { status: r.response.status, body: await r.response.text() };
    }

    it.each(NON_LEDGER)("%s: GATEWAY_TOKEN ter-set (walau kosong) → 503", async (p) => {
      for (const gatewayToken of ["token-produksi", "", " "]) {
        const r = await coba(p, { gatewayToken });
        expect(r.status, `${p} ${JSON.stringify(gatewayToken)}`).toBe(503);
        expect(r.body).toContain("GATEWAY_TOKEN");
        expect(r.body).not.toContain("token-produksi");
      }
    });

    it.each(NON_LEDGER)("%s: proses root → 503", async (p) => {
      const r = await coba(p, { uid: 0 });
      expect(r.status).toBe(503);
      expect(r.body).toContain("root");
    });

    it("tanpa GATEWAY_TOKEN dan bukan root → bypass tetap berlaku (dev mock)", async () => {
      for (const p of NON_LEDGER) expect((await coba(p, { uid: 1000 })).status, p).toBe(200);
      expect((await coba("/api/gw/chat", { uid: undefined })).status).toBe(200);
    });

    it("/api/ledger/* tetap memakai aturan bypass ledger, walau GATEWAY_TOKEN ter-set atau root", async () => {
      expect((await coba("/api/ledger/overview", { gatewayToken: "x", uid: 0 })).status).toBe(200);
      const prodCairn = await guardRequest("/api/ledger/overview", hdr(), {
        access: dev,
        cairnUrl: "http://127.0.0.1:7420",
        log: sepi,
        gatewayToken: "x",
        uid: 0,
      });
      expect(prodCairn.ok).toBe(false);
    });

    it("tanpa bypass (production) aturan JWT biasa, GATEWAY_TOKEN tidak relevan", async () => {
      const r = await guardRequest("/api/gw/chat", hdr(await sign()), { access: PROD, jwks, log: sepi, gatewayToken: "x", uid: 0 });
      expect(r.ok).toBe(true);
    });

    it("middleware: env dev + bypass + GATEWAY_TOKEN → /api/gw/chat 503", async () => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("LEDGER_DEV_BYPASS", "1");
      vi.stubEnv("CAIRN_URL", CAIRN_DEV);
      vi.stubEnv("GATEWAY_TOKEN", "token-produksi");
      for (const k of ["CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "LEDGER_OWNER_EMAILS"]) vi.stubEnv(k, undefined);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { middleware } = await import("@/middleware");
        const res = await middleware(new NextRequest("http://127.0.0.1:3900/api/gw/chat", { method: "POST" }));
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ ok: false, error: { kind: "access-config" } });
      } finally {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
      }
    });
  });

  it("body JSON untuk /api tidak peka huruf (/API/gw/x)", async () => {
    const r = await guard("/API/gw/chat");
    if (r.ok) throw new Error("harus ditolak");
    expect(r.response.status).toBe(401);
    expect(r.response.headers.get("content-type")).toMatch(/json/);
  });

  it("respons /api: JSON no-store dengan reason + error.kind; halaman: text/plain", async () => {
    const r = await guard(P);
    if (r.ok) throw new Error("harus ditolak");
    expect(r.response.headers.get("cache-control")).toBe("no-store");
    expect(await r.response.json()).toMatchObject({ ok: false, error: { kind: "access" } });
    const page = await guard("/s/abc");
    if (page.ok) throw new Error("harus ditolak");
    expect(page.response.status).toBe(401);
    expect(page.response.headers.get("content-type")).toMatch(/^text\/plain/);
  });

  it("log tidak memuat token", async () => {
    const logs: string[] = [];
    const token = await sign({ aud: "aud-lain" });
    await guardRequest(P, hdr(token), { access: PROD, jwks, log: (m) => logs.push(m) });
    expect(logs).toEqual(["[akses] ditolak (401) /api/gw/chat"]);
  });
});

// ---------------------------------------------------------------------------
// Inventaris rute: setiap src/app/api/**/route.ts WAJIB punya keputusan eksplisit
// di sini (dan di docs/auth-rute.md). Rute baru tanpa entri → tes gagal; di
// runtime rute itu tetap jatuh ke default CF Access.
// ---------------------------------------------------------------------------

const ROOT = process.cwd();
const API_DIR = path.join(ROOT, "src/app/api");

const KEPUTUSAN: Record<string, AksesRute> = {
  "/api/artifact": "cf-access",
  "/api/build-id": "cf-access",
  "/api/gw/attach": "cf-access",
  "/api/gw/audio/speak": "cf-access",
  "/api/gw/audio/speak-stream": "cf-access",
  "/api/gw/audio/speak-stream/[id]/done": "cf-access",
  "/api/gw/audio/speak-stream/[id]/stop": "cf-access",
  "/api/gw/audio/speak-stream/[id]/text": "cf-access",
  "/api/gw/audio/summarize": "cf-access",
  "/api/gw/audio/transcribe": "cf-access",
  "/api/gw/audio/transcribe-local": "cf-access",
  "/api/gw/chat": "cf-access",
  "/api/gw/control": "cf-access",
  "/api/gw/health": "publik",
  "/api/gw/media": "cf-access",
  "/api/gw/model/info": "cf-access",
  "/api/gw/model/options": "cf-access",
  "/api/gw/model/set": "cf-access",
  "/api/gw/push/subscribe": "cf-access",
  "/api/gw/push/unsubscribe": "cf-access",
  "/api/gw/push/vapid": "cf-access",
  "/api/gw/search": "cf-access",
  "/api/gw/sessions": "cf-access",
  "/api/gw/sessions/[id]": "cf-access",
  "/api/gw/sessions/[id]/messages": "cf-access",
  "/api/gw/sessions/auto-title": "cf-access",
  "/api/gw/stream": "cf-access",
  "/api/gw/stream/speak/[id]": "cf-access",
  "/api/gw/t3/status": "cf-access",
  "/api/gw/test-notify": "cf-access",
  "/api/gw/widget": "cf-access",
  "/api/ledger/[...path]": "cf-access",
  "/api/seneschal/arahan": "cf-access",
  "/api/seneschal/kendali": "cf-access",
  "/api/seneschal/kuota": "cf-access",
  "/api/seneschal/status": "cf-access",
  "/api/seneschal/tugas": "cf-access",
  "/api/t3/link": "bearer-t3-link",
  "/api/vault": "cf-access",
  "/api/widget/action": "bearer-widget",
  "/api/widget/events": "bearer-widget",
  "/api/widget/summary": "bearer-widget",
};

function ruteApi(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "__tests__") out.push(...ruteApi(full));
    } else if (/^route\.(ts|tsx|js)$/.test(name)) {
      out.push("/" + path.relative(path.join(ROOT, "src/app"), dir).split(path.sep).join("/"));
    }
  }
  return out.sort();
}

/** Pola rute → path contoh (segmen dinamis diisi). */
const contoh = (pola: string) => pola.replace(/\[\.\.\.[^\]]+\]/g, "approvals/a1").replace(/\[[^\]]+\]/g, "abc123");

describe("inventaris rute src/app/api", () => {
  const ditemukan = ruteApi(API_DIR);

  it("setiap rute punya keputusan eksplisit (dan tidak ada entri basi)", () => {
    expect(ditemukan).toEqual(Object.keys(KEPUTUSAN).sort());
  });

  it.each(Object.entries(KEPUTUSAN))("%s → %s", (pola, akses) => {
    expect(aksesUntukPath(contoh(pola))).toBe(akses);
  });

  it("docs/auth-rute.md mencantumkan setiap rute dengan keputusannya", () => {
    const doc = readFileSync(path.join(ROOT, "docs/auth-rute.md"), "utf8");
    const LABEL: Record<AksesRute, string> = {
      "cf-access": "CF Access",
      "bearer-widget": "Bearer widget",
      "bearer-t3-link": "Bearer link T3",
      publik: "Publik",
    };
    for (const [pola, akses] of Object.entries(KEPUTUSAN)) {
      const baris = doc.split("\n").find((l) => l.startsWith(`| \`${pola}\` |`));
      expect(baris, pola).toBeDefined();
      expect(baris, pola).toContain(`| ${LABEL[akses]} |`);
    }
  });
});

describe("pengecualian dicocokkan persis: variasi path jatuh ke CF Access", () => {
  it.each([
    "/api/gw/health/",
    "/API/gw/health",
    "/api/gw/health/x",
    "/api/gw/healthz",
    "/api/widget",
    "/api/widget/",
    "/api/widget/summary/",
    "/api/widget/summary/x",
    "/api/widget/../gw/chat",
    "/api/t3/link/",
    "/API/t3/link",
    "/api/t3/link/x",
    "/api/t3/links",
    "/_next/static/../../api/gw/chat",
    "/_next/static/./x.js",
    "/_next/static/",
    "/_next/static/%2e%2e/api/gw/chat",
    "/_next/image",
    "/icons/../api/gw/chat",
    "/icons/x/y.png",
    "/icons/.png",
    "/sw.js/",
    "/maintenance/x",
    "/",
    "/s/abc",
    "/ledger",
    "/widget",
    "/api",
    "/api/tidak-ada",
  ])("%s → cf-access", (p) => {
    expect(aksesUntukPath(p)).toBe("cf-access");
  });

  it.each([
    "/manifest.webmanifest",
    "/sw.js",
    "/favicon.ico",
    "/maintenance",
    "/icons/icon-v2-192.png",
    "/icons/logo.svg",
    "/_next/static/abcDEF123/_buildManifest.js",
    "/_next/static/chunks/app/page-0a1b2c.js",
    "/_next/static/css/f00.css",
    "/_next/static/media/font.4a5b.woff2",
  ])("%s → publik", (p) => {
    expect(aksesUntukPath(p)).toBe("publik");
  });
});

// ---------------------------------------------------------------------------
// Middleware sungguhan (src/middleware.ts) dengan env production tiruan:
// permintaan langsung ke loopback (127.0.0.1:3900, tanpa nginx/Cloudflare).
// ---------------------------------------------------------------------------

describe("middleware: permintaan loopback tanpa JWT", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function envProduksi() {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", TEAM);
    vi.stubEnv("CF_ACCESS_AUD", AUD);
    vi.stubEnv("LEDGER_OWNER_EMAILS", OWNER);
    vi.stubEnv("LEDGER_DEV_BYPASS", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  }

  /** JWKS tiruan: fetch global hanya menjawab URL certs tim; CF nyata tidak pernah dipanggil. */
  function jwksTiruan() {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url === `${ORIGIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
      }
      return new Response("tidak ada", { status: 404 });
    });
    return calls;
  }

  const req = (p: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new NextRequest(`http://127.0.0.1:3900${p}`, init);

  const lolos = (res: Response) => res.headers.get("x-middleware-next") === "1";

  it.each(Object.entries(KEPUTUSAN).filter(([, a]) => a === "cf-access"))("%s tanpa JWT → 401", async (pola) => {
    envProduksi();
    const { middleware } = await import("@/middleware");
    for (const method of ["GET", "POST"]) {
      const res = await middleware(req(contoh(pola), { method }));
      expect(res.status, `${method} ${pola}`).toBe(401);
      expect(lolos(res)).toBe(false);
    }
  });

  it("header identitas palsu tanpa JWT tidak membantu", async () => {
    envProduksi();
    const { middleware } = await import("@/middleware");
    const res = await middleware(
      req("/api/gw/control", {
        method: "POST",
        headers: {
          "cf-access-authenticated-user-email": OWNER,
          "x-forwarded-for": "198.51.100.4",
          "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware",
        },
      })
    );
    expect(res.status).toBe(401);
  });

  it("env CF Access tidak ada → 503 (bukan lolos)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", "");
    vi.stubEnv("CF_ACCESS_AUD", "");
    vi.stubEnv("LEDGER_OWNER_EMAILS", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { middleware } = await import("@/middleware");
    expect((await middleware(req("/api/gw/chat", { method: "POST" }))).status).toBe(503);
  });

  it("rute bearer (widget, link T3) dan publik diteruskan ke handler tanpa JWT", async () => {
    envProduksi();
    const { middleware } = await import("@/middleware");
    expect(lolos(await middleware(req("/api/t3/link", { method: "POST", body: "{}" })))).toBe(true);
    for (const p of ["/api/widget/summary", "/api/widget/events", "/api/gw/health", "/sw.js", "/manifest.webmanifest"]) {
      expect(lolos(await middleware(req(p))), p).toBe(true);
    }
    expect(lolos(await middleware(req("/api/widget/action", { method: "POST", body: "{}" })))).toBe(true);
  });

  it("JWT sah (JWKS tiruan) → diteruskan; SSE GET tidak disentuh; salinan body POST dihabiskan", async () => {
    envProduksi();
    const calls = jwksTiruan();
    const { middleware } = await import("@/middleware");
    const token = await sign();

    const sse = req("/api/gw/stream?session=abc", { headers: { [CF_HEADER]: token, accept: "text/event-stream" } });
    expect(lolos(await middleware(sse))).toBe(true);
    expect(lolos(await middleware(req("/api/gw/stream/speak/abc", { headers: { [CF_HEADER]: token } })))).toBe(true);

    const post = req("/api/gw/chat", { method: "POST", headers: { [CF_HEADER]: token }, body: '{"text":"halo"}' });
    expect(lolos(await middleware(post))).toBe(true);
    // Salinan body milik middleware dibaca habis (body-middleware.ts); handler membaca salinan
    // Next yang terpisah (utuh: src/lib/access/__tests__/body-middleware.test.ts).
    expect(post.bodyUsed).toBe(true);
    expect(sse.bodyUsed).toBe(false);

    expect(calls.every((u) => u === `${ORIGIN}/cdn-cgi/access/certs`)).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("JWT sah tetapi email di luar allowlist → 403", async () => {
    envProduksi();
    jwksTiruan();
    const { middleware } = await import("@/middleware");
    const post = req("/api/gw/control", { method: "POST", headers: { [CF_HEADER]: await sign({ email: "x@contoh.id" }) }, body: "{}" });
    const res = await middleware(post);
    expect(res.status).toBe(403);
    expect(post.bodyUsed).toBe(false); // ditolak sebelum body dibaca
  });
});
