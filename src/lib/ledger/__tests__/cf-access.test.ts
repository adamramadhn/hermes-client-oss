import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, createRemoteJWKSet, customFetch, errors, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

import {
  actorFromEmail,
  cairnPort,
  CF_HEADER,
  cfAccessConfigFromEnv,
  claimEmail,
  isDevBypass,
  jwksTakTersedia,
  parseOwnerEmails,
  teamOrigin,
  verifyCfAccess,
  type CfAccessConfig,
} from "@/lib/ledger/cf-access";

const ORIGIN = "https://tim.cloudflareaccess.com";
const AUD = "aud-tag-123";
const OWNERS = "pemilik@contoh.id, Kedua@Contoh.ID";
const PROD: CfAccessConfig = { nodeEnv: "production", teamDomain: "tim.cloudflareaccess.com", aud: AUD, ownerEmails: OWNERS, devBypass: undefined };
const KOSONG: CfAccessConfig = { nodeEnv: undefined, teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: undefined };
const LOKAL = "http://127.0.0.1:7421";

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwk: JWK;

beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey;
  jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  otherKey = (await generateKeyPair("RS256")).privateKey;
});

const local = () => createLocalJWKSet({ keys: [jwk] });
const headers = (token?: string, extra: Record<string, string> = {}) =>
  new Headers({ ...(token ? { [CF_HEADER]: token } : {}), ...extra });

type Over = {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  /** null = klaim tidak ada; nilai non-string untuk uji tipe. */
  email?: unknown;
  kid?: string;
  common_name?: string;
  extra?: Record<string, unknown>;
};

async function sign(over: Over = {}, key: CryptoKey = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = { ...over.extra };
  if (over.email !== null) claims.email = over.email ?? "pemilik@contoh.id";
  if (over.common_name) claims.common_name = over.common_name;
  let jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: over.kid ?? "k1" })
    .setIssuer(over.iss ?? ORIGIN)
    .setAudience(over.aud ?? [AUD])
    .setIssuedAt(now - 10)
    .setExpirationTime(over.exp ?? now + 600);
  if (over.nbf !== undefined) jwt = jwt.setNotBefore(over.nbf);
  return jwt.sign(key);
}

describe("NODE_ENV, LEDGER_DEV_BYPASS, dan CAIRN_URL", () => {
  const NODE_ENVS = ["development", "production", undefined, "", "test", "staging", "Development", "dev", " development"];
  const FLAGS = ["1", undefined, "", "0", "true", "yes", " 1", "1 ", "01"];
  const URLS_AMAN = ["http://127.0.0.1:7421", "http://localhost:3999/", "https://cairn.contoh.id"];
  const URLS_DITOLAK = [
    "http://127.0.0.1:7420",
    "http://127.0.0.1:07420",
    "http://localhost:7420/",
    "https://cairn.contoh.id:7420",
    undefined,
    "",
    "bukan url",
    "ftp://127.0.0.1:7421",
  ];

  it("bypass hanya bila LEDGER_DEV_BYPASS='1' DAN NODE_ENV='development' (persis)", () => {
    for (const nodeEnv of NODE_ENVS)
      for (const flag of FLAGS) expect(isDevBypass(nodeEnv, flag)).toBe(nodeEnv === "development" && flag === "1");
  });

  it("semua kombinasi: bypass hanya lolos dengan kedua syarat + CAIRN_URL aman; selain itu aturan production", async () => {
    for (const nodeEnv of NODE_ENVS)
      for (const devBypass of FLAGS)
        for (const cairnUrl of [...URLS_AMAN, ...URLS_DITOLAK]) {
          const diminta = nodeEnv === "development" && devBypass === "1";
          const aman = URLS_AMAN.includes(cairnUrl as string);
          const tag = JSON.stringify({ nodeEnv, devBypass, cairnUrl });

          // Tanpa konfigurasi Access sama sekali.
          const tanpaKonfig = await verifyCfAccess(headers(), { ...KOSONG, nodeEnv, devBypass }, { cairnUrl });
          if (diminta && aman) expect(tanpaKonfig, tag).toEqual({ ok: true, actor: "hermes-client-dev", bypass: true });
          else expect(tanpaKonfig, tag).toMatchObject({ ok: false, status: 503 });

          // Konfigurasi Access lengkap, tanpa JWT: bypass yang diminta SELALU ditolak
          // (CF_ACCESS_AUD/LEDGER_OWNER_EMAILS ter-set), selain itu 401.
          const tanpaJwt = await verifyCfAccess(headers(), { ...PROD, nodeEnv, devBypass }, { jwks: local, cairnUrl });
          if (diminta) expect(tanpaJwt, tag).toMatchObject({ ok: false, status: 503 });
          else expect(tanpaJwt, tag).toMatchObject({ ok: false, status: 401 });
        }
  });

  it("bypass yang ditolak karena :7420 menyebut alasannya dan tidak jatuh ke JWT", async () => {
    const r = await verifyCfAccess(
      headers(await sign()),
      { ...KOSONG, nodeEnv: "development", devBypass: "1" },
      { jwks: local, cairnUrl: "http://127.0.0.1:7420" }
    );
    expect(r).toEqual({ ok: false, status: 503, pesan: "bypass dev ditolak: CAIRN_URL menunjuk Cairn produksi" });
  });

  describe("bypass ditolak bila CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, atau LEDGER_OWNER_EMAILS ter-set", () => {
    const PESAN =
      "bypass dev ditolak: CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD / LEDGER_OWNER_EMAILS ter-set (konfigurasi production)";
    const URL_LOKAL = [LOKAL, "http://[::1]:7421"];
    const DIMINTA = { NODE_ENV: "development", LEDGER_DEV_BYPASS: "1" };
    const SET: Record<string, string>[] = [
      { CF_ACCESS_AUD: "aud-tag-123" },
      { LEDGER_OWNER_EMAILS: "pemilik@contoh.id" },
      { CF_ACCESS_AUD: "aud-tag-123", LEDGER_OWNER_EMAILS: "pemilik@contoh.id" },
      { CF_ACCESS_AUD: "" },
      { CF_ACCESS_AUD: "   " },
      { LEDGER_OWNER_EMAILS: "" },
      { LEDGER_OWNER_EMAILS: " , " },
      { CF_ACCESS_TEAM_DOMAIN: "tim.cloudflareaccess.com", CF_ACCESS_AUD: "aud-tag-123", LEDGER_OWNER_EMAILS: "pemilik@contoh.id" },
      { CF_ACCESS_TEAM_DOMAIN: "tim.cloudflareaccess.com" },
      { CF_ACCESS_TEAM_DOMAIN: "" },
      { CF_ACCESS_TEAM_DOMAIN: "   " },
      { CF_ACCESS_TEAM_DOMAIN: "bukan domain valid" },
      { CF_ACCESS_TEAM_DOMAIN: "tim.cloudflareaccess.com", CF_ACCESS_AUD: "aud-tag-123" },
      { CF_ACCESS_TEAM_DOMAIN: "tim.cloudflareaccess.com", LEDGER_OWNER_EMAILS: "pemilik@contoh.id" },
    ];

    it("NODE_ENV=development + LEDGER_DEV_BYPASS=1 + salah satu env → 503, dengan atau tanpa JWT, CAIRN_URL aman", async () => {
      for (const extra of SET)
        for (const cairnUrl of URL_LOKAL)
          for (const token of [undefined, await sign(), await sign({ email: "orang@lain.id" })]) {
            const cfg = cfAccessConfigFromEnv({ ...DIMINTA, ...extra } as NodeJS.ProcessEnv);
            const r = await verifyCfAccess(headers(token), cfg, { jwks: local, cairnUrl });
            expect(r, JSON.stringify({ extra, cairnUrl, token: !!token })).toEqual({ ok: false, status: 503, pesan: PESAN });
          }
    });

    it("CF_ACCESS_TEAM_DOMAIN saja (termasuk kosong) + CAIRN_URL :7421 / [::1]:7421 → 503", async () => {
      for (const CF_ACCESS_TEAM_DOMAIN of ["tim.cloudflareaccess.com", "", " "])
        for (const cairnUrl of URL_LOKAL) {
          const cfg = cfAccessConfigFromEnv({ ...DIMINTA, CF_ACCESS_TEAM_DOMAIN } as NodeJS.ProcessEnv);
          expect(cfg.teamDomain).toBe(CF_ACCESS_TEAM_DOMAIN); // mentah, tidak di-trim jadi undefined
          expect(await verifyCfAccess(headers(), cfg, { cairnUrl }), JSON.stringify({ CF_ACCESS_TEAM_DOMAIN, cairnUrl })).toEqual({
            ok: false,
            status: 503,
            pesan: PESAN,
          });
        }
    });

    it("env production ter-set dicek SEBELUM CAIRN_URL (pesan tetap soal env)", async () => {
      const cfg = cfAccessConfigFromEnv({ ...DIMINTA, LEDGER_OWNER_EMAILS: "pemilik@contoh.id" } as NodeJS.ProcessEnv);
      for (const cairnUrl of [undefined, "http://127.0.0.1:7420", LOKAL])
        expect(await verifyCfAccess(headers(), cfg, { cairnUrl })).toEqual({ ok: false, status: 503, pesan: PESAN });
    });

    it("tanpa ketiga env sama sekali → bypass lolos (CAIRN_URL :7421 / [::1]:7421)", async () => {
      for (const cairnUrl of URL_LOKAL) {
        const cfg = cfAccessConfigFromEnv({ ...DIMINTA } as NodeJS.ProcessEnv);
        expect(await verifyCfAccess(headers(), cfg, { cairnUrl })).toEqual({ ok: true, actor: "hermes-client-dev", bypass: true });
      }
    });

    it("env yang sama tanpa bypass diminta → aturan production biasa", async () => {
      const cfg = cfAccessConfigFromEnv({
        NODE_ENV: "development",
        CF_ACCESS_TEAM_DOMAIN: "tim.cloudflareaccess.com",
        CF_ACCESS_AUD: ` ${AUD} `,
        LEDGER_OWNER_EMAILS: OWNERS,
      } as NodeJS.ProcessEnv);
      expect(await verifyCfAccess(headers(await sign()), cfg, { jwks: local })).toEqual({ ok: true, actor: "owner:pemilik@contoh.id", bypass: false });
      expect(await verifyCfAccess(headers(), cfg, { jwks: local })).toMatchObject({ ok: false, status: 401 });
    });
  });

  it("tanpa bypass, JWT valid tetap memakai aturan production penuh (actor dari email)", async () => {
    for (const nodeEnv of NODE_ENVS) {
      const r = await verifyCfAccess(headers(await sign()), { ...PROD, nodeEnv }, { jwks: local, cairnUrl: LOKAL });
      expect(r).toEqual({ ok: true, actor: "owner:pemilik@contoh.id", bypass: false });
    }
  });

  it("cairnPort: port efektif, 07420 dinormalisasi, kosong/tidak valid → null", () => {
    expect(cairnPort("http://127.0.0.1:07420")).toBe(7420);
    expect(cairnPort("http://127.0.0.1")).toBe(80);
    expect(cairnPort("https://h")).toBe(443);
    expect(cairnPort("http://127.0.0.1:x@h:7999")).toBe(7999);
    for (const u of [undefined, "", "bukan url", "ftp://h:21"]) expect(cairnPort(u)).toBeNull();
  });
});

describe("verifyCfAccess (production)", () => {
  it("konfigurasi kosong/tidak valid → 503 (fail closed)", async () => {
    const token = await sign();
    for (const cfg of [
      { ...PROD, teamDomain: undefined },
      { ...PROD, aud: undefined },
      { ...PROD, aud: "" },
      { ...PROD, aud: "   " },
      { ...PROD, teamDomain: "http://tim.cloudflareaccess.com" },
      { ...PROD, ownerEmails: undefined },
      { ...PROD, ownerEmails: "" },
      { ...PROD, ownerEmails: " , ,  " },
      { ...PROD, ownerEmails: "pemilik@contoh.id, *@contoh.id" },
      { ...PROD, ownerEmails: "pemilik@contoh.id, contoh.id" },
    ]) {
      const r = await verifyCfAccess(headers(token), cfg, { jwks: local });
      expect(r, JSON.stringify(cfg)).toMatchObject({ ok: false, status: 503 });
    }
  });

  it("tanpa header → 401", async () => {
    expect(await verifyCfAccess(headers(), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
  });

  it("email di allowlist (beda huruf besar-kecil) → lolos", async () => {
    const r1 = await verifyCfAccess(headers(await sign()), PROD, { jwks: local });
    expect(r1).toEqual({ ok: true, actor: "owner:pemilik@contoh.id", bypass: false });
    const r2 = await verifyCfAccess(headers(await sign({ email: "KEDUA@contoh.id" })), PROD, { jwks: local });
    expect(r2).toEqual({ ok: true, actor: "owner:kedua@contoh.id", bypass: false });
  });

  it("email di luar allowlist → 403", async () => {
    for (const email of ["orang@lain.id", "pemilik@contoh.id.evil.com", "xpemilik@contoh.id", ""]) {
      const r = await verifyCfAccess(headers(await sign({ email })), PROD, { jwks: local });
      expect(r, email).toMatchObject({ ok: false, status: 403 });
    }
  });

  describe("klaim email mentah: regex ASCII tanpa trim, baru lowercase", () => {
    const KELVIN = "\u212A";
    // OWNERS memuat kedua@contoh.id; "\u212A".toLowerCase() === "k".
    const DITOLAK: [string, unknown][] = [
      ["Kelvin di local part", `${KELVIN}edua@contoh.id`],
      ["Kelvin + huruf besar", `${KELVIN}EDUA@CONTOH.ID`],
      ["BOM di depan", "\uFEFFpemilik@contoh.id"],
      ["BOM di belakang", "pemilik@contoh.id\uFEFF"],
      ["NBSP di depan", "\u00A0pemilik@contoh.id"],
      ["NBSP di belakang", "pemilik@contoh.id\u00A0"],
      ["spasi di depan/belakang", " pemilik@contoh.id "],
      ["tab", "\tpemilik@contoh.id"],
      ["newline di belakang", "pemilik@contoh.id\n"],
      ["CRLF di belakang", "pemilik@contoh.id\r\n"],
      ["zero-width space", "pemilik\u200B@contoh.id"],
      ["İ (U+0130)", "PEMILIK@CONTOH.\u0130D"],
      ["ı dotless (U+0131)", "pemilik@contoh.\u0131d"],
      ["fullwidth p", "\uFF50emilik@contoh.id"],
      ["huruf Kiril р", "\u0440emilik@contoh.id"],
      ["combining", "p\u0301emilik@contoh.id"],
      ["null byte", "pemilik@contoh.id\u0000"],
      ["titik di akhir", "pemilik@contoh.id."],
      ["plus tag", "pemilik+x@contoh.id"],
      ["dua email dengan koma", "pemilik@contoh.id,orang@lain.id"],
      ["kosong", ""],
      ["array", ["pemilik@contoh.id"]],
      ["objek", { email: "pemilik@contoh.id" }],
      ["angka", 1],
      ["boolean", true],
    ];

    it("variasi tak terduga → 403", async () => {
      for (const [nama, email] of DITOLAK) {
        const r = await verifyCfAccess(headers(await sign({ email })), PROD, { jwks: local });
        expect(r, nama).toEqual({ ok: false, status: 403, pesan: "akses ditolak: akun tidak diizinkan untuk ledger" });
      }
    });

    it("Kelvin tidak cocok walau allowlist memuat padanan ASCII-nya persis", async () => {
      const cfg = { ...PROD, ownerEmails: "kowner@kontoh.id" };
      for (const email of [`${KELVIN}owner@kontoh.id`, `kowner@${KELVIN}ontoh.id`, `${KELVIN}OWNER@${KELVIN}ONTOH.ID`]) {
        expect(email.toLowerCase()).toBe("kowner@kontoh.id"); // prasyarat: lowercase naif akan cocok
        expect(await verifyCfAccess(headers(await sign({ email })), cfg, { jwks: local }), email).toMatchObject({ ok: false, status: 403 });
      }
      expect(await verifyCfAccess(headers(await sign({ email: "KOwner@Kontoh.ID" })), cfg, { jwks: local })).toEqual({
        ok: true,
        actor: "owner:kowner@kontoh.id",
        bypass: false,
      });
    });

    it("kasus yang sudah lolos sebelumnya tetap lolos (huruf besar ASCII)", async () => {
      for (const [email, actor] of [
        ["pemilik@contoh.id", "owner:pemilik@contoh.id"],
        ["PEMILIK@CONTOH.ID", "owner:pemilik@contoh.id"],
        ["Kedua@contoh.id", "owner:kedua@contoh.id"],
      ])
        expect(await verifyCfAccess(headers(await sign({ email })), PROD, { jwks: local }), email).toEqual({ ok: true, actor, bypass: false });
    });

    it("claimEmail: unit", () => {
      expect(claimEmail({ email: "A@B.co" })).toBe("a@b.co");
      expect(claimEmail({ email: `${KELVIN}@b.co` })).toBeNull();
      expect(claimEmail({ email: " a@b.co" })).toBeNull();
      expect(claimEmail({})).toBeNull();
      expect(claimEmail({ email: "a@b.co", email_verified: false })).toBeNull();
      expect(claimEmail({ email: "a@b.co", email_verified: null })).toBeNull();
      expect(claimEmail({ email: "a@b.co", email_verified: undefined })).toBeNull();
      expect(claimEmail({ email: "a@b.co", email_verified: true })).toBe("a@b.co");
      expect(claimEmail({ email: "a@b.co", email_verified: "true" })).toBe("a@b.co");
    });
  });

  describe("email_verified", () => {
    it("selain true / \"true\" / tidak ada → 403", async () => {
      const DITOLAK: unknown[] = [
        false,
        "false",
        "FALSE",
        "False",
        "TRUE",
        "True",
        " true",
        "true ",
        0,
        1,
        "1",
        "0",
        "no",
        "yes",
        "",
        null,
        [],
        [true],
        ["true"],
        {},
        { value: true },
      ];
      for (const email_verified of DITOLAK) {
        const r = await verifyCfAccess(headers(await sign({ extra: { email_verified } })), PROD, { jwks: local });
        expect(r, JSON.stringify(email_verified)).toMatchObject({ ok: false, status: 403 });
      }
    });

    it("tidak ada, true, atau \"true\" → tetap diterima", async () => {
      for (const extra of [{}, { email_verified: true }, { email_verified: "true" }]) {
        const r = await verifyCfAccess(headers(await sign({ extra })), PROD, { jwks: local });
        expect(r, JSON.stringify(extra)).toEqual({ ok: true, actor: "owner:pemilik@contoh.id", bypass: false });
      }
    });
  });

  it("header JWT ganda (sah+asing, asing+sah, sah+sah) → 401", async () => {
    const sah = await sign();
    const asing = await sign({ email: "orang@lain.id" });
    for (const pair of [
      [sah, asing],
      [asing, sah],
      [sah, sah],
    ]) {
      const h = new Headers();
      for (const t of pair) h.append(CF_HEADER, t);
      expect(await verifyCfAccess(h, PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("prefix Bearer atau token berspasi di tengah → 401", async () => {
    const sah = await sign();
    for (const t of [`Bearer ${sah}`, `${sah} ${sah}`]) expect(await verifyCfAccess(headers(t), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
  });

  it("service token (tanpa klaim email) → selalu 403", async () => {
    const r = await verifyCfAccess(headers(await sign({ email: null, common_name: "pemilik@contoh.id" })), PROD, { jwks: local });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("email hanya dari klaim JWT terverifikasi, tidak pernah dari header lain", async () => {
    const spoof = { "cf-access-authenticated-user-email": "pemilik@contoh.id" };
    // JWT sah milik orang lain + header email pemilik → tetap 403.
    const r1 = await verifyCfAccess(headers(await sign({ email: "orang@lain.id" }), spoof), PROD, { jwks: local });
    expect(r1).toMatchObject({ ok: false, status: 403 });
    // Header email pemilik tanpa JWT → 401.
    expect(await verifyCfAccess(headers(undefined, spoof), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
    // JWT palsu (kunci lain) berisi email pemilik → 401 (email tak pernah dibaca).
    const forged = await sign({}, otherKey);
    expect(await verifyCfAccess(headers(forged, spoof), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
  });

  it("team domain dengan https:// dan garis miring tetap cocok", async () => {
    const r = await verifyCfAccess(headers(await sign()), { ...PROD, teamDomain: `${ORIGIN}/` }, { jwks: local });
    expect(r.ok).toBe(true);
  });

  it("toleransi jam kecil: kedaluwarsa 10 dtk lolos, 5 menit ditolak", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await verifyCfAccess(headers(await sign({ exp: now - 10 })), PROD, { jwks: local })).ok).toBe(true);
    expect(await verifyCfAccess(headers(await sign({ exp: now - 300 })), PROD, { jwks: local })).toMatchObject({
      ok: false,
      status: 401,
    });
    expect(await verifyCfAccess(headers(await sign({ nbf: now + 300 })), PROD, { jwks: local })).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  it("aud salah, iss salah, kid tak dikenal, kunci lain → 401", async () => {
    const bad = [
      await sign({ aud: "aud-lain" }),
      await sign({ iss: "https://lain.cloudflareaccess.com" }),
      await sign({ kid: "k-asing" }),
      await sign({}, otherKey),
      "bukan.jwt.valid",
    ];
    for (const token of bad) {
      expect(await verifyCfAccess(headers(token), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("alg none dan HS256 ditolak", async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: ORIGIN, aud: [AUD], exp: now + 600, iat: now, email: "pemilik@contoh.id" };
    const none = `${b64({ alg: "none", kid: "k1" })}.${b64(claims)}.`;
    const hs = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .sign(new TextEncoder().encode("rahasia-yang-cukup-panjang-untuk-hs256!!"));
    for (const token of [none, hs]) {
      expect(await verifyCfAccess(headers(token), PROD, { jwks: local })).toMatchObject({ ok: false, status: 401 });
    }
  });

  describe("JWKS jarak jauh", () => {
    let hang: Server;
    let hangUrl: string;
    beforeAll(async () => {
      hang = createServer(() => {
        /* tidak pernah menjawab */
      });
      await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
      hangUrl = `http://127.0.0.1:${(hang.address() as AddressInfo).port}/cdn-cgi/access/certs`;
    });
    afterAll(() => {
      hang.closeAllConnections();
      hang.close();
    });

    it("timeout fetch JWKS → 503 (menolak)", async () => {
      const jwks = () => createRemoteJWKSet(new URL(hangUrl), { timeoutDuration: 150 });
      const r = await verifyCfAccess(headers(await sign()), PROD, { jwks });
      expect(r).toMatchObject({ ok: false, status: 503 });
    });

    /** JWKS jarak jauh dengan fetch tiruan (tanpa jaringan): jalur jose `remote.js` asli. */
    const remoteTiruan = (jawab: () => Response | Promise<Response>) => () =>
      createRemoteJWKSet(new URL("https://tim.cloudflareaccess.com/cdn-cgi/access/certs"), {
        [customFetch]: async () => jawab(),
      });

    it.each([
      ["HTTP 500", () => new Response("galat", { status: 500 })],
      ["HTTP 404", () => new Response("tidak ada", { status: 404 })],
      ["HTTP 302 ke halaman login", () => new Response("", { status: 302, headers: { location: "https://x/login" } })],
      ["HTTP 200 tetapi bukan JSON", () => new Response("<html>", { status: 200 })],
      ["HTTP 200 JSON tanpa keys", () => Response.json({ hello: 1 })],
      ["HTTP 200 keys bukan daftar", () => Response.json({ keys: "x" })],
      ["HTTP 200 kunci privat", () => Response.json({ keys: [{ ...jwk, d: "AAAA" }] })],
    ])("JWKS %s → 503 (bukan 401: tak ada overlay login berulang)", async (_, jawab) => {
      const r = await verifyCfAccess(headers(await sign()), PROD, { jwks: remoteTiruan(jawab) });
      expect(r).toMatchObject({ ok: false, status: 503, pesan: "verifikasi Cloudflare Access tidak tersedia" });
    });

    it("JWKS sehat lewat fetch tiruan: token sah lolos, token buruk tetap 401", async () => {
      const jwks = remoteTiruan(() => Response.json({ keys: [jwk] }));
      expect(await verifyCfAccess(headers(await sign()), PROD, { jwks })).toMatchObject({ ok: true });
      for (const token of [await sign({ kid: "asing" }), await sign({}, otherKey), await sign({ aud: "lain" }), "x.y.z"]) {
        expect(await verifyCfAccess(headers(token), PROD, { jwks })).toMatchObject({ ok: false, status: 401 });
      }
    });

    it("jwksTakTersedia: hanya kegagalan JWKS, bukan kesalahan token", () => {
      expect(jwksTakTersedia(new TypeError("fetch failed"))).toBe(true);
      expect(jwksTakTersedia(new errors.JWKSTimeout())).toBe(true);
      expect(jwksTakTersedia(new errors.JWKSInvalid("x"))).toBe(true);
      expect(jwksTakTersedia(new errors.JOSEError("Expected 200 OK from the JSON Web Key Set HTTP response"))).toBe(true);
      for (const e of [
        new errors.JWSInvalid("x"),
        new errors.JWTInvalid("x"),
        new errors.JOSEAlgNotAllowed("x"),
        new errors.JWSSignatureVerificationFailed(),
        new errors.JWKSNoMatchingKey(),
        new errors.JWKSMultipleMatchingKeys(),
        new errors.JOSENotSupported("x"),
      ]) {
        expect(jwksTakTersedia(e), e.constructor.name).toBe(false);
      }
    });

    it("JWKS tak terjangkau → 503 (menolak)", async () => {
      const jwks = () => createRemoteJWKSet(new URL("http://127.0.0.1:1/certs"), { timeoutDuration: 500 });
      const r = await verifyCfAccess(headers(await sign()), PROD, { jwks });
      expect(r).toMatchObject({ ok: false, status: 503 });
    });
  });
});

describe("helper", () => {
  it("teamOrigin", () => {
    expect(teamOrigin("tim.cloudflareaccess.com")).toBe(ORIGIN);
    expect(teamOrigin("https://tim.cloudflareaccess.com/")).toBe(ORIGIN);
    expect(teamOrigin("http://tim.cloudflareaccess.com")).toBeNull();
    expect(teamOrigin("tim.cloudflareaccess.com/jalur")).toBeNull();
  });

  it("parseOwnerEmails: huruf kecil, trim; kosong/tidak valid → null", () => {
    expect([...(parseOwnerEmails(" A@B.co ,c.d+e@f-g.id,, ") ?? [])]).toEqual(["a@b.co", "c.d+e@f-g.id"]);
    for (const raw of [undefined, "", " , ", "*", "*@b.co", "b.co", "a@b", "a@b.co x@y.co", "a@b.co,bukan email"]) {
      expect(parseOwnerEmails(raw), String(raw)).toBeNull();
    }
  });

  it("actorFromEmail menyanitasi karakter", () => {
    expect(actorFromEmail("a.b+c@d-e.id")).toBe("owner:a.b+c@d-e.id");
    expect(actorFromEmail("evil\r\nX: 1")).toBe("owner:evil__X__1");
    expect(actorFromEmail("a".repeat(500))).toHaveLength("owner:".length + 120);
  });
});
