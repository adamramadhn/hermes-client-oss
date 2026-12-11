import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

import { handleLedgerRequest, MAX_BODY_BYTES, type LedgerHandlerDeps } from "@/lib/ledger/handler";
import { matchLedgerRoute } from "@/lib/ledger/policy";
import { cairnConfigFromEnv } from "@/lib/ledger/upstream";
import { PESAN_VERSI_WAJIB, type CairnApproval } from "@/lib/ledger/types";

const TOKEN = "tok-owner-RAHASIA-0123456789abcdef0123456789abcdef";
const CAIRN = { url: "http://127.0.0.1:7421", token: TOKEN };
const DEV = { nodeEnv: "development", teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: "1" };
const ORIGIN = "https://tim.cloudflareaccess.com";
const PROD = { nodeEnv: "production", teamDomain: "tim.cloudflareaccess.com", aud: "aud-1", ownerEmails: "pemilik@contoh.id", devBypass: undefined };

// ── Cairn palsu ─────────────────────────────────────────────────────────────
type Handler = (req: { method: string; path: string; headers: Headers; body: string | null }) => Response | Promise<Response>;
interface Call {
  method: string;
  path: string;
  headers: Headers;
  body: string | null;
}

const ok = (data: unknown) => Response.json(data);
const cairnError = (status: number, kode: string, pesan: string) => Response.json({ error: { kode, pesan, detail: null } }, { status });

function approval(over: Partial<CairnApproval> = {}): CairnApproval {
  return {
    id: "APR-1",
    project: "PRJ-1",
    task: "T-1",
    jenis: "spec",
    kartu: { keputusan: "Setujui?" },
    status: "waiting",
    keputusan: null,
    catatan: null,
    pending: null,
    gerbang: null,
    dibuat: "2026-12-04T00:00:00.000Z",
    ...over,
  };
}

const BASE: Record<string, Handler> = {
  "GET /ledger/approvals?status=waiting": () =>
    ok([approval(), approval({ id: "APR-2", project: "PRJ-2", task: "T-9", kartu: "teks saja" })]),
  "GET /ledger/projects": () =>
    ok([
      { id: "PRJ-1", nama: "Kerangka", tujuan: "t", repo: "a/b" },
      { id: "PRJ-2", nama: "Laporan", tujuan: "t", repo: "x" },
    ]),
  "GET /ledger/tasks": () => ok([]),
  "GET /ledger/pending?status=open": () => ok([]),
  "GET /ledger/queue": () => ok([]),
  "GET /ledger/projects/PRJ-1/digest": () => ok({ project: "PRJ-1", nama: "Kerangka", digest: "Tujuan: x\nKondisi: y", dihitung: "z" }),
  "GET /ledger/projects/PRJ-2/digest": () => ok({ project: "PRJ-2", nama: "Laporan", digest: "Tujuan: a", dihitung: "z" }),
};

function fakeCairn(over: Record<string, Handler> = {}) {
  const routes = { ...BASE, ...over };
  const calls: Call[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const call = {
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      headers: new Headers(init?.headers),
      body: (init?.body as string) ?? null,
    };
    calls.push(call);
    const h = routes[`${call.method} ${call.path}`];
    if (!h) return cairnError(404, "TIDAK_DITEMUKAN", `rute ${call.path} tidak ada`);
    // Hormati timeout/abort seperti fetch asli.
    const signal = init?.signal;
    return await Promise.race([
      Promise.resolve(h(call)),
      new Promise<Response>((_, rej) => {
        signal?.addEventListener("abort", () => rej(signal.reason));
      }),
    ]);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// ── pengumpul keluaran untuk uji kebocoran ──────────────────────────────────
const logs: string[] = [];
const seen: string[] = [];

async function run(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown; cairn?: Record<string, Handler>; deps?: Partial<LedgerHandlerDeps> } = {}
) {
  const { fetchImpl, calls } = fakeCairn(opts.cairn);
  const req = new Request(`http://localhost:3900/api/ledger/${path}`, {
    method,
    headers: opts.headers,
    body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
  });
  const res = await handleLedgerRequest(req, path.split("/"), {
    access: DEV,
    cairn: CAIRN,
    fetch: fetchImpl,
    timeoutMs: 100,
    log: (m) => logs.push(m),
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    ...opts.deps,
  });
  const text = await res.text();
  seen.push(text, JSON.stringify([...res.headers]));
  return { res, status: res.status, body: JSON.parse(text), calls };
}

const POST_HEADERS = { "content-type": "application/json", "idempotency-key": "kunci-uji-0001", "sec-fetch-site": "same-origin" };

describe("allowlist rute", () => {
  it("hanya overview, summary, decide", () => {
    expect(matchLedgerRoute("GET", ["overview"])).toEqual({ ok: true, route: { kind: "overview" } });
    expect(matchLedgerRoute("POST", ["approvals", "APR-3", "decide"])).toEqual({ ok: true, route: { kind: "decide", id: "APR-3" } });
    expect(matchLedgerRoute("POST", ["overview"])).toEqual({ ok: false, status: 405 });
    expect(matchLedgerRoute("GET", ["approvals", "APR-3", "decide"])).toEqual({ ok: false, status: 405 });
    for (const segs of [["queue", "T-1", "requeue"], ["approvals", "../x", "decide"], ["approvals"], ["projects"], []]) {
      expect(matchLedgerRoute("POST", segs).ok).toBe(false);
      expect(matchLedgerRoute("GET", segs).ok).toBe(false);
    }
  });

  it("rute lain 404 tanpa menyentuh Cairn", async () => {
    const r = await run("POST", "queue/T-1/requeue");
    expect(r.status).toBe(404);
    expect(r.calls).toHaveLength(0);
  });
});

describe("Cloudflare Access di route", () => {
  let key: CryptoKey;
  let jwk: JWK;
  beforeAll(async () => {
    const kp = await generateKeyPair("RS256", { extractable: true });
    key = kp.privateKey;
    jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256" };
  });
  const jwks = () => createLocalJWKSet({ keys: [jwk] });
  const jwt = (email: string, extra: Record<string, unknown> = {}) =>
    new SignJWT({ ...extra, email })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ORIGIN)
      .setAudience("aud-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key);

  it("production tanpa JWT → 401, Cairn tidak dipanggil", async () => {
    for (const path of ["overview", "summary", "approvals/APR-1/decide"]) {
      const r = await run(path.includes("decide") ? "POST" : "GET", path, {
        deps: { access: PROD, jwks },
        headers: POST_HEADERS,
        body: path.includes("decide") ? { keputusan: "setuju" } : undefined,
      });
      expect(r.status).toBe(401);
      expect(r.body.error.kind).toBe("access");
      expect(r.calls).toHaveLength(0);
    }
  });

  it("production JWT valid + email di allowlist → lolos; X-Cairn-Actor dari email", async () => {
    const r = await run("GET", "summary", {
      deps: { access: PROD, jwks },
      headers: { "cf-access-jwt-assertion": await jwt("Pemilik@Contoh.ID") },
    });
    expect(r.status).toBe(200);
    expect(r.calls[0].headers.get("x-cairn-actor")).toBe("owner:pemilik@contoh.id");
  });

  it("email Kelvin / BOM / NBSP / spasi / email_verified=false → 403, Cairn tidak dipanggil", async () => {
    const tokens = [
      await jwt("pemilik@contoh.id"), // kontrol: sah
      await jwt("\uFEFFpemilik@contoh.id"),
      await jwt("pemilik@contoh.id\u00A0"),
      await jwt(" Pemilik@Contoh.ID "),
      await jwt("pemilik@contoh.id", { email_verified: false }),
    ];
    const kelvin = await run("GET", "summary", {
      deps: { access: { ...PROD, ownerEmails: "kowner@contoh.id" }, jwks },
      headers: { "cf-access-jwt-assertion": await jwt("\u212Aowner@contoh.id") },
    });
    expect(kelvin.status).toBe(403);
    expect(kelvin.calls).toHaveLength(0);
    for (const [i, t] of tokens.entries()) {
      const r = await run("GET", "summary", { deps: { access: PROD, jwks }, headers: { "cf-access-jwt-assertion": t } });
      expect(r.status, String(i)).toBe(i === 0 ? 200 : 403);
      if (i > 0) expect(r.calls, String(i)).toHaveLength(0);
    }
  });

  it("JWT valid tetapi email di luar allowlist → 403, Cairn tidak dipanggil (header email palsu diabaikan)", async () => {
    for (const path of ["overview", "summary", "approvals/APR-1/decide"]) {
      const r = await run(path.includes("decide") ? "POST" : "GET", path, {
        deps: { access: PROD, jwks },
        headers: {
          ...POST_HEADERS,
          "cf-access-jwt-assertion": await jwt("orang@lain.id"),
          "cf-access-authenticated-user-email": "pemilik@contoh.id",
        },
        body: path.includes("decide") ? { keputusan: "setuju" } : undefined,
      });
      expect(r.status).toBe(403);
      expect(r.body.error.kind).toBe("access");
      expect(r.calls).toHaveLength(0);
    }
  });

  it("production tanpa LEDGER_OWNER_EMAILS → 503 walau JWT valid", async () => {
    const r = await run("GET", "summary", {
      deps: { access: { ...PROD, ownerEmails: "" }, jwks },
      headers: { "cf-access-jwt-assertion": await jwt("pemilik@contoh.id") },
    });
    expect(r.status).toBe(503);
    expect(r.body.error.kind).toBe("access-config");
    expect(r.calls).toHaveLength(0);
  });

  it("NODE_ENV 'test' / kosong / 'staging' tidak bypass", async () => {
    for (const nodeEnv of ["test", undefined, "staging"]) {
      const r = await run("GET", "summary", { deps: { access: { ...PROD, nodeEnv } } });
      expect(r.status).toBe(401);
      expect(r.calls).toHaveLength(0);
    }
  });

  it("production tanpa CF_ACCESS_* → 503, Cairn tidak dipanggil", async () => {
    const r = await run("GET", "overview", {
      deps: { access: { nodeEnv: "production", teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: undefined } },
      headers: { "cf-access-jwt-assertion": await jwt("a@b.c") },
    });
    expect(r.status).toBe(503);
    expect(r.calls).toHaveLength(0);
  });

  it("CAIRN_URL wajib: tanpa default; kosong di production → 503 config, Cairn tidak dipanggil", async () => {
    expect(cairnConfigFromEnv({ NODE_ENV: "production" }).url).toBeUndefined();
    expect(cairnConfigFromEnv({ NODE_ENV: "production", CAIRN_URL: "   " }).url).toBeUndefined();
    const r = await run("GET", "summary", {
      deps: { access: PROD, jwks, cairn: { url: undefined, token: TOKEN } },
      headers: { "cf-access-jwt-assertion": await jwt("pemilik@contoh.id") },
    });
    expect(r.status).toBe(503);
    expect(r.body.error).toEqual({ kind: "config", pesan: "CAIRN_URL belum di-set di server" });
    expect(r.calls).toHaveLength(0);
  });

  it("NODE_ENV=development tanpa LEDGER_DEV_BYPASS=1 → tidak bypass", async () => {
    for (const devBypass of [undefined, "", "0", "true"]) {
      const r = await run("GET", "summary", { deps: { access: { ...DEV, devBypass } } });
      expect(r.status).toBe(503);
      expect(r.calls).toHaveLength(0);
    }
  });

  it("NODE_ENV=development + LEDGER_DEV_BYPASS=1 + CF_ACCESS_AUD/LEDGER_OWNER_EMAILS ter-set → 503, Cairn tidak dipanggil", async () => {
    for (const extra of [{ aud: "aud-1" }, { ownerEmails: "pemilik@contoh.id" }, { aud: "" }, { ownerEmails: "" }]) {
      const r = await run("GET", "summary", {
        deps: { access: { ...DEV, ...extra }, jwks },
        headers: { "cf-access-jwt-assertion": await jwt("pemilik@contoh.id") },
      });
      expect(r.status, JSON.stringify(extra)).toBe(503);
      expect(r.body.error.kind).toBe("access-config");
      expect(r.calls).toHaveLength(0);
    }
  });

  it("NODE_ENV=development + LEDGER_DEV_BYPASS=1 + CF_ACCESS_TEAM_DOMAIN ter-set (CAIRN_URL :7421 / [::1]:7421) → 503", async () => {
    for (const teamDomain of ["tim.cloudflareaccess.com", "", "  "])
      for (const url of ["http://127.0.0.1:7421", "http://[::1]:7421"]) {
        const r = await run("GET", "summary", { deps: { access: { ...DEV, teamDomain }, cairn: { url, token: TOKEN }, jwks } });
        expect(r.status, JSON.stringify({ teamDomain, url })).toBe(503);
        expect(r.body.error.kind).toBe("access-config");
        expect(r.calls).toHaveLength(0);
      }
  });

  it("LEDGER_DEV_BYPASS=1 di production → tidak bypass (401 tanpa JWT)", async () => {
    const r = await run("GET", "summary", { deps: { access: { ...PROD, devBypass: "1" }, jwks } });
    expect(r.status).toBe(401);
    expect(r.calls).toHaveLength(0);
  });

  it("bypass ke CAIRN_URL berport 7420 (termasuk 07420) → 503, Cairn tidak dipanggil", async () => {
    for (const url of ["http://127.0.0.1:7420", "http://127.0.0.1:07420", "http://localhost:7420/"]) {
      const r = await run("GET", "summary", { deps: { cairn: { url, token: TOKEN } } });
      expect(r.status).toBe(503);
      expect(r.body.error.kind).toBe("access-config");
      expect(r.calls).toHaveLength(0);
    }
  });

  it("dev bypass memakai actor hermes-client-dev dan bearer owner", async () => {
    const r = await run("GET", "summary");
    expect(r.status).toBe(200);
    expect(r.calls[0].headers.get("x-cairn-actor")).toBe("hermes-client-dev");
    expect(r.calls[0].headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
});

describe("overview dan error state", () => {
  it("sukses: snapshot lengkap", async () => {
    const r = await run("GET", "overview");
    expect(r.status).toBe(200);
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    expect(r.body.fetchedAt).toBe("2026-12-04T10:00:00.000Z");
    expect(r.body.approvals).toHaveLength(2);
    expect(r.body.digests["PRJ-1"].ok).toBe(true);
    expect(r.body.pending).toEqual({ ok: true, data: [] });
  });

  it("daftar approval gagal → seluruh overview error", async () => {
    const r = await run("GET", "overview", {
      cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(500, "INTERNAL", "kesalahan internal") },
    });
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: { kind: "upstream", pesan: "Cairn menjawab 500" } });
  });

  it("digest satu project gagal → kartu lain utuh, digest itu error", async () => {
    const r = await run("GET", "overview", {
      cairn: { "GET /ledger/projects/PRJ-2/digest": () => cairnError(500, "INTERNAL", "x") },
    });
    expect(r.status).toBe(200);
    expect(r.body.approvals).toHaveLength(2);
    expect(r.body.digests["PRJ-1"].ok).toBe(true);
    expect(r.body.digests["PRJ-2"]).toEqual({ ok: false, error: { kind: "upstream", pesan: "Cairn menjawab 500" } });
  });

  it("ID project tidak valid dari Cairn → digest itu error tanpa request; ID valid tetap diambil", async () => {
    const r = await run("GET", "overview", {
      cairn: {
        "GET /ledger/approvals?status=waiting": () =>
          ok([
            approval(),
            approval({ id: "APR-2", project: ".." }),
            approval({ id: "APR-3", project: "PRJ-1/../../health" }),
            approval({ id: "APR-4", project: "prj-1" }),
            approval({ id: "APR-5", project: "PRJ-1 " }),
          ]),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.digests["PRJ-1"].ok).toBe(true);
    for (const bad of ["..", "PRJ-1/../../health", "prj-1", "PRJ-1 "]) {
      expect(r.body.digests[bad]).toEqual({ ok: false, error: { kind: "upstream", pesan: "ID project tidak valid dari Cairn" } });
    }
    const digestCalls = r.calls.filter((c) => c.path.includes("digest") || c.path === "/ledger/health" || c.path === "/health");
    expect(digestCalls.map((c) => c.path)).toEqual(["/ledger/projects/PRJ-1/digest"]);
  });

  it("pending atau antrean gagal → seksinya error, bukan daftar kosong", async () => {
    const r = await run("GET", "overview", {
      cairn: {
        "GET /ledger/pending?status=open": () => {
          throw new TypeError("fetch failed");
        },
        "GET /ledger/queue": () => new Response("<html>", { status: 200 }),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.pending).toEqual({ ok: false, error: { kind: "unreachable", pesan: "Cairn tidak terjangkau" } });
    expect(r.body.queue.ok).toBe(false);
    expect(r.body.queue.error.kind).toBe("upstream");
  });

  it("Cairn mati → 502 unreachable", async () => {
    const r = await run("GET", "overview", {
      deps: {
        fetch: (async () => {
          throw new TypeError("fetch failed");
        }) as typeof fetch,
      },
    });
    expect(r.status).toBe(502);
    expect(r.body.error.kind).toBe("unreachable");
  });

  it("Cairn lambat → 504 timeout", async () => {
    const r = await run("GET", "summary", {
      cairn: { "GET /ledger/approvals?status=waiting": () => new Promise<Response>(() => {}) },
    });
    expect(r.status).toBe(504);
    expect(r.body.error.kind).toBe("timeout");
  });

  it("Cairn 401 (token owner salah) → 502 auth", async () => {
    const r = await run("GET", "overview", {
      cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(401, "TIDAK_TEROTENTIKASI", "token tidak ada atau tidak dikenal") },
    });
    expect(r.status).toBe(502);
    expect(r.body.error).toEqual({ kind: "auth", pesan: "Cairn menolak token owner (401). Periksa CAIRN_TOKEN_OWNER di server." });
  });

  it("Cairn 403 → 502 forbidden dengan pesan Cairn", async () => {
    const r = await run("GET", "summary", {
      cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(403, "TERLARANG", "peran agent tidak boleh") },
    });
    expect(r.status).toBe(502);
    expect(r.body.error).toEqual({ kind: "forbidden", pesan: "Cairn menolak aksi ini (403): peran agent tidak boleh" });
  });

  it("token owner belum di-set → 503 config tanpa memanggil Cairn", async () => {
    const r = await run("GET", "overview", { deps: { cairn: { url: CAIRN.url, token: undefined } } });
    expect(r.status).toBe(503);
    expect(r.body.error.kind).toBe("config");
    expect(r.calls).toHaveLength(0);
  });

  it("summary menghitung approval menunggu; daftar kosong = 0 hanya bila sukses", async () => {
    expect((await run("GET", "summary")).body).toEqual({ fetchedAt: "2026-12-04T10:00:00.000Z", waiting: 2 });
    const empty = await run("GET", "summary", { cairn: { "GET /ledger/approvals?status=waiting": () => ok([]) } });
    expect(empty.body.waiting).toBe(0);
  });
});

describe("keputusan approval", () => {
  const decide = (body: unknown, cairn: Record<string, Handler> = {}, headers = POST_HEADERS) =>
    run("POST", "approvals/APR-1/decide", { body, cairn, headers });

  const waiting = (over: Partial<CairnApproval> = {}) => ({ "GET /ledger/approvals/APR-1": () => ok(approval(over)) });

  it("setuju terkirim dengan Idempotency-Key dan catatan", async () => {
    const r = await decide(
      { keputusan: "setuju", catatan: "  ok  " },
      {
        ...waiting(),
        "POST /ledger/approvals/APR-1/decide": (req) =>
          ok(approval({ status: "decided", ...JSON.parse(req.body ?? "{}") })),
      }
    );
    expect(r.status).toBe(200);
    expect(r.body.replayed).toBe(false);
    const post = r.calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(post.body!)).toEqual({ keputusan: "setuju", catatan: "ok" });
    expect(post.headers.get("idempotency-key")).toBe("kunci-uji-0001");
  });

  it("setuju spec tanpa catatan boleh", async () => {
    const r = await decide({ keputusan: "setuju" }, { ...waiting(), "POST /ledger/approvals/APR-1/decide": () => ok(approval({ status: "decided", keputusan: "setuju" })) });
    expect(r.status).toBe(200);
  });

  it("tolak tanpa catatan → 422, tidak dikirim ke Cairn", async () => {
    const r = await decide({ keputusan: "tolak", catatan: "   " }, waiting());
    expect(r.status).toBe(422);
    expect(r.body.error.pesan).toBe("catatan wajib untuk Tolak");
    expect(r.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("setuju waiver (tunda) tanpa catatan → 422", async () => {
    const r = await decide({ keputusan: "setuju" }, waiting({ jenis: "tunda", pending: "PND-2", gerbang: "task" }));
    expect(r.status).toBe(422);
    expect(r.body.error.pesan).toBe("catatan wajib untuk waiver (tunda)");
  });

  const DEV_ACTOR = "hermes-client-dev";

  it("kirim ulang keputusan identik oleh actor yang sama → replayed, tanpa POST kedua", async () => {
    const r = await decide(
      { keputusan: "tolak", catatan: "tidak" },
      waiting({ status: "decided", keputusan: "tolak", catatan: "tidak", diputuskan_oleh: DEV_ACTOR })
    );
    expect(r.status).toBe(200);
    expect(r.body.replayed).toBe(true);
    expect(r.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("keputusan identik tetapi oleh actor lain → 409 'sudah diputuskan oleh <actor>'", async () => {
    const r = await decide(
      { keputusan: "tolak", catatan: "tidak" },
      waiting({ status: "decided", keputusan: "tolak", catatan: "tidak", diputuskan_oleh: "owner:lain@contoh.id" })
    );
    expect(r.status).toBe(409);
    expect(r.body.error).toEqual({ kind: "conflict", pesan: "APR-1 sudah diputuskan oleh owner:lain@contoh.id (tolak)", aturan: "bukan_waiting" });
  });

  it("keputusan identik tanpa diputuskan_oleh dari Cairn → 409 (tidak dianggap replay)", async () => {
    const r = await decide({ keputusan: "tolak", catatan: "tidak" }, waiting({ status: "decided", keputusan: "tolak", catatan: "tidak" }));
    expect(r.status).toBe(409);
    expect(r.body.error.pesan).toBe("APR-1 sudah diputuskan oleh (tidak diketahui) (tolak)");
  });

  it("sudah diputuskan berbeda (actor sama) → 409", async () => {
    const r = await decide({ keputusan: "setuju" }, waiting({ status: "decided", keputusan: "tolak", catatan: "x", diputuskan_oleh: DEV_ACTOR }));
    expect(r.status).toBe(409);
    expect(r.body.error).toEqual({ kind: "conflict", pesan: `APR-1 sudah diputuskan oleh ${DEV_ACTOR} (tolak)`, aturan: "bukan_waiting" });
  });

  it("dibatalkan → 409", async () => {
    const r = await decide({ keputusan: "setuju" }, waiting({ status: "dibatalkan" }));
    expect(r.status).toBe(409);
    expect(r.body.error.pesan).toBe("APR-1 sudah dibatalkan");
  });

  it("balapan: Cairn 409 lalu ternyata keputusan sama oleh actor sama → replayed", async () => {
    let n = 0;
    const r = await decide(
      { keputusan: "setuju" },
      {
        "GET /ledger/approvals/APR-1": () =>
          ok(approval(n++ === 0 ? {} : { status: "decided", keputusan: "setuju", diputuskan_oleh: DEV_ACTOR })),
        "POST /ledger/approvals/APR-1/decide": () => cairnError(409, "KONFLIK", "approval APR-1 berstatus decided, bukan waiting"),
      }
    );
    expect(r.status).toBe(200);
    expect(r.body.replayed).toBe(true);
  });

  it("balapan: dua pemutus bersamaan, keputusan sama → yang kalah dapat 409 dengan nama pemenang", async () => {
    let n = 0;
    const r = await decide(
      { keputusan: "setuju" },
      {
        "GET /ledger/approvals/APR-1": () =>
          ok(approval(n++ === 0 ? {} : { status: "decided", keputusan: "setuju", diputuskan_oleh: "owner:lain@contoh.id" })),
        "POST /ledger/approvals/APR-1/decide": () => cairnError(409, "KONFLIK", "approval APR-1 berstatus decided, bukan waiting"),
      }
    );
    expect(r.status).toBe(409);
    expect(r.body.error).toEqual({ kind: "conflict", pesan: "APR-1 sudah diputuskan oleh owner:lain@contoh.id (setuju)", aturan: "bukan_waiting" });
  });

  describe("versi approval", () => {
    const VERSI_OK = "0123456789abcdef";
    const post = (r: { calls: { method: string; body: string | null }[] }) => r.calls.filter((c) => c.method === "POST");
    const decided = (req: { body: string | null }) => ok(approval({ status: "decided", ...JSON.parse(req.body ?? "{}"), versi: undefined }));

    it("versi dari kartu diteruskan ke body /decide bersama keputusan dan catatan", async () => {
      const r = await decide(
        { keputusan: "setuju", catatan: "ok", versi: VERSI_OK },
        { ...waiting({ versi: VERSI_OK }), "POST /ledger/approvals/APR-1/decide": decided }
      );
      expect(r.status).toBe(200);
      expect(JSON.parse(post(r)[0].body!)).toEqual({ keputusan: "setuju", catatan: "ok", versi: VERSI_OK });
    });

    it("kartu tanpa versi (Cairn lama): field versi tidak dikirim", async () => {
      const r = await decide({ keputusan: "setuju" }, { ...waiting(), "POST /ledger/approvals/APR-1/decide": decided });
      expect(r.status).toBe(200);
      expect(JSON.parse(post(r)[0].body!)).toEqual({ keputusan: "setuju" });
    });

    it("hanya keputusan, catatan, versi yang diteruskan; field lain dibuang", async () => {
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK, diputuskan_oleh: "x", status: "decided", extra: { a: 1 } },
        { ...waiting(), "POST /ledger/approvals/APR-1/decide": decided }
      );
      expect(Object.keys(JSON.parse(post(r)[0].body!)).sort()).toEqual(["keputusan", "versi"]);
    });

    it.each([
      ["huruf besar", "0123456789ABCDEF"],
      ["terlalu pendek", "0123abcd"],
      ["terlalu panjang", "0123456789abcdef0"],
      ["bukan heks", "zzzzzzzzzzzzzzzz"],
      ["berisi spasi / newline", "0123456789abcde\n"],
      ["injeksi", '0123456789abcdef","keputusan":"setuju'],
      ["angka", 1234567890123456],
      ["null", null],
      ["objek", { $ne: "" }],
      ["string kosong", ""],
    ])("versi tidak valid (%s) → 422, Cairn tidak dipanggil", async (_nama, versi) => {
      const r = await decide({ keputusan: "setuju", versi }, waiting());
      expect(r.status).toBe(422);
      expect(r.body.error.kind).toBe("validation");
      expect(r.calls).toHaveLength(0);
    });

    const konflik = (aturan: string, pesan: string, extra: Record<string, unknown> = {}) => () =>
      Response.json({ error: { kode: "KONFLIK", pesan, detail: { aturan, ...extra } } }, { status: 409 });

    it("409 versi_basi → 409 conflict dengan aturan; tepat satu POST (tanpa retry)", async () => {
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        {
          ...waiting({ versi: VERSI_OK }),
          "POST /ledger/approvals/APR-1/decide": konflik("versi_basi", "approval APR-1 sudah berubah sejak dilihat; muat ulang sebelum memutuskan", { versi_dikirim: VERSI_OK }),
        }
      );
      expect(r.status).toBe(409);
      expect(r.body.error.kind).toBe("conflict");
      expect(r.body.error.aturan).toBe("versi_basi");
      expect(post(r)).toHaveLength(1);
    });

    it("409 digantikan → aturan digantikan; tepat satu POST", async () => {
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        {
          ...waiting({ versi: VERSI_OK, digantikan_oleh: "APR-9" }),
          "POST /ledger/approvals/APR-1/decide": konflik("digantikan", "approval APR-1 sudah digantikan APR-9; putuskan approval terbaru", { digantikan_oleh: "APR-9" }),
        }
      );
      expect(r.status).toBe(409);
      expect(r.body.error.aturan).toBe("digantikan");
      expect(post(r)).toHaveLength(1);
    });

    it("409 bukan_waiting dari Cairn (balapan; kini sudah diputuskan orang lain) → aturan bukan_waiting", async () => {
      let n = 0;
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        {
          "GET /ledger/approvals/APR-1": () =>
            ok(n++ === 0 ? approval({ versi: VERSI_OK }) : approval({ status: "decided", keputusan: "tolak", catatan: "x", diputuskan_oleh: "owner:lain@contoh.id" })),
          "POST /ledger/approvals/APR-1/decide": konflik("bukan_waiting", "approval APR-1 berstatus decided, bukan waiting"),
        }
      );
      expect(r.status).toBe(409);
      expect(r.body.error.aturan).toBe("bukan_waiting");
      expect(r.body.error.pesan).toBe("APR-1 sudah diputuskan oleh owner:lain@contoh.id (tolak)");
      expect(post(r)).toHaveLength(1);
    });

    it("sudah diputuskan saat dibaca (halaman basi) → 409 bukan_waiting tanpa POST", async () => {
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        waiting({ status: "decided", keputusan: "tolak", catatan: "x", diputuskan_oleh: "owner:lain@contoh.id" })
      );
      expect(r.status).toBe(409);
      expect(r.body.error.aturan).toBe("bukan_waiting");
      expect(post(r)).toHaveLength(0);
    });

    it("kirim ulang keputusan yang sama dengan versi lama (ketukan ganda) tetap replayed, bukan 409", async () => {
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        waiting({ status: "decided", keputusan: "setuju", diputuskan_oleh: DEV_ACTOR, versi: "fedcba9876543210" })
      );
      expect(r.status).toBe(200);
      expect(r.body.replayed).toBe(true);
    });

    it("409 versi_basi lalu ternyata keputusan sama oleh actor sama (balapan ketukan ganda) → replayed", async () => {
      let n = 0;
      const r = await decide(
        { keputusan: "setuju", versi: VERSI_OK },
        {
          "GET /ledger/approvals/APR-1": () =>
            ok(n++ === 0 ? approval({ versi: VERSI_OK }) : approval({ status: "decided", keputusan: "setuju", diputuskan_oleh: DEV_ACTOR })),
          "POST /ledger/approvals/APR-1/decide": konflik("versi_basi", "approval APR-1 sudah berubah"),
        }
      );
      expect(r.status).toBe(200);
      expect(r.body.replayed).toBe(true);
    });

    it("aturan di luar daftar dibuang; 409 tetap conflict", async () => {
      const r = await decide(
        { keputusan: "setuju" },
        { ...waiting(), "POST /ledger/approvals/APR-1/decide": konflik("aturan_asing", "bentrok") }
      );
      expect(r.status).toBe(409);
      expect(r.body.error).toEqual({ kind: "conflict", pesan: "bentrok" });
    });

    it("422 versi_wajib dari Cairn → validation + aturan versi_wajib, pesan = petunjuk muat ulang aplikasi", async () => {
      const r = await decide(
        { keputusan: "setuju" },
        {
          ...waiting(),
          "POST /ledger/approvals/APR-1/decide": () =>
            Response.json({ error: { kode: "VALIDASI", pesan: "versi wajib dikirim saat memutuskan approval", detail: { aturan: "versi_wajib" } } }, { status: 422 }),
        }
      );
      expect(r.status).toBe(422);
      // Pesan ditimpa agar bundle lama (yang hanya menampilkan pesan) pun memberi petunjuk benar.
      expect(r.body.error).toEqual({ kind: "validation", pesan: PESAN_VERSI_WAJIB, aturan: "versi_wajib" });
      expect(PESAN_VERSI_WAJIB).toMatch(/^Aplikasi perlu dimuat ulang/);
    });
  });

  it("Cairn 403 pada decide (token bukan owner) → 502 forbidden", async () => {
    const r = await decide(
      { keputusan: "setuju" },
      { ...waiting(), "POST /ledger/approvals/APR-1/decide": () => cairnError(403, "TERLARANG", "peran agent tidak boleh putuskanApproval") }
    );
    expect(r.status).toBe(502);
    expect(r.body.error.kind).toBe("forbidden");
  });

  it("approval tak ada → 404", async () => {
    const r = await decide({ keputusan: "setuju" });
    expect(r.status).toBe(404);
    expect(r.body.error.kind).toBe("notfound");
  });

  it("tanpa Idempotency-Key, bukan JSON, atau lintas situs → ditolak sebelum Cairn", async () => {
    const cases = [
      { headers: { ...POST_HEADERS, "idempotency-key": "" }, status: 422 },
      { headers: { ...POST_HEADERS, "idempotency-key": "pendek" }, status: 422 },
      { headers: { ...POST_HEADERS, "content-type": "text/plain" }, status: 422 },
      { headers: { ...POST_HEADERS, "sec-fetch-site": "cross-site" }, status: 401 },
    ];
    for (const c of cases) {
      const r = await decide({ keputusan: "setuju" }, waiting(), c.headers);
      expect(r.status).toBe(c.status);
      expect(r.calls).toHaveLength(0);
    }
    const bad = await run("POST", "approvals/APR-1/decide", { headers: POST_HEADERS, body: "{rusak", cairn: waiting() });
    expect(bad.status).toBe(422);
  });

  it("body tidak valid → 422", async () => {
    for (const body of [{}, { keputusan: "mungkin" }, { keputusan: "setuju", catatan: 5 }, { keputusan: "setuju", catatan: "x".repeat(4001) }]) {
      expect((await decide(body, waiting())).status).toBe(422);
    }
  });
});

describe("tutup task (POST tasks/{T-n}/cancel)", () => {
  const ALASAN = "Duplikat pilot; sudah selesai lewat T-4";
  const task = (over: Record<string, unknown> = {}) => ({
    id: "T-2",
    project: "PRJ-2",
    judul: "Pilot",
    repo: "a/b",
    status: "spec",
    alasan_blocked: [],
    depends_on: [],
    alasan_dibatalkan: null,
    ...over,
  });
  const cancel = (body: unknown, cairn: Record<string, Handler> = {}, headers = POST_HEADERS) =>
    run("POST", "tasks/T-2/cancel", { body, cairn, headers });
  const ada = (over: Record<string, unknown> = {}) => ({ "GET /ledger/tasks/T-2": () => ok(task(over)) });
  const dibatalkan = (req: { body: string | null }) =>
    ok(task({ status: "dibatalkan", alasan_dibatalkan: JSON.parse(req.body ?? "{}").alasan }));

  it("allowlist: hanya POST tasks/T-n/cancel", () => {
    expect(matchLedgerRoute("POST", ["tasks", "T-2", "cancel"])).toEqual({ ok: true, route: { kind: "cancel", id: "T-2" } });
    expect(matchLedgerRoute("GET", ["tasks", "T-2", "cancel"])).toEqual({ ok: false, status: 405 });
    for (const segs of [["tasks", "../x", "cancel"], ["tasks", "T-2", "transition"], ["tasks", "T-2"], ["tasks", "APR-1", "cancel"]]) {
      expect(matchLedgerRoute("POST", segs).ok).toBe(false);
    }
  });

  it("terkirim ke Cairn dengan alasan ter-trim, Idempotency-Key, dan actor; hanya field alasan", async () => {
    const r = await cancel({ alasan: `  ${ALASAN}  `, status: "merged", lain: 1 }, { ...ada(), "POST /ledger/tasks/T-2/cancel": dibatalkan });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ replayed: false, task: { id: "T-2", status: "dibatalkan", alasan_dibatalkan: ALASAN } });
    const post = r.calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(post.body!)).toEqual({ alasan: ALASAN });
    expect(post.headers.get("idempotency-key")).toBe("kunci-uji-0001");
    expect(post.headers.get("x-cairn-actor")).toBe("hermes-client-dev");
  });

  it("alasan tidak sah → 422 tanpa memanggil Cairn", async () => {
    for (const body of [{}, { alasan: "" }, { alasan: "   " }, { alasan: 5 }, { alasan: "a".repeat(501) }, { alasan: "dua\nbaris" }, { alasan: "bidi\u202e" }, [], "x"]) {
      const r = await cancel(body, ada());
      expect(r.status).toBe(422);
      expect(r.calls).toHaveLength(0);
    }
  });

  it("sudah dibatalkan dengan alasan sama → replayed tanpa POST; alasan lain → 409 task_dibatalkan", async () => {
    const sama = await cancel({ alasan: ALASAN }, ada({ status: "dibatalkan", alasan_dibatalkan: ALASAN }));
    expect(sama.status).toBe(200);
    expect(sama.body.replayed).toBe(true);
    expect(sama.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    const lain = await cancel({ alasan: "lain" }, ada({ status: "dibatalkan", alasan_dibatalkan: ALASAN }));
    expect(lain.status).toBe(409);
    expect(lain.body.error.aturan).toBe("task_dibatalkan");
  });

  it("merged → 409 sudah_merged tanpa POST", async () => {
    const r = await cancel({ alasan: ALASAN }, ada({ status: "merged" }));
    expect(r.status).toBe(409);
    expect(r.body.error.aturan).toBe("sudah_merged");
    expect(r.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("409 Cairn anak_aktif / dependen_aktif / antrean_ci diteruskan dengan aturan + pesan Cairn", async () => {
    for (const aturan of ["anak_aktif", "dependen_aktif", "antrean_ci"]) {
      const r = await cancel(
        { alasan: ALASAN },
        {
          ...ada(),
          "POST /ledger/tasks/T-2/cancel": () =>
            Response.json({ error: { kode: "KONFLIK", pesan: `task T-2 ${aturan} (T-3)`, detail: { aturan } } }, { status: 409 }),
        }
      );
      expect(r.status).toBe(409);
      expect(r.body.error).toMatchObject({ kind: "conflict", aturan });
      expect(r.body.error.pesan).toContain("T-3");
    }
  });

  it("balapan: Cairn 409 lalu ternyata sudah dibatalkan dengan alasan sama → replayed", async () => {
    let n = 0;
    const r = await cancel(
      { alasan: ALASAN },
      {
        "GET /ledger/tasks/T-2": () => ok(n++ === 0 ? task() : task({ status: "dibatalkan", alasan_dibatalkan: ALASAN })),
        "POST /ledger/tasks/T-2/cancel": () =>
          Response.json({ error: { kode: "KONFLIK", pesan: "x", detail: { aturan: "task_dibatalkan" } } }, { status: 409 }),
      }
    );
    expect(r.status).toBe(200);
    expect(r.body.replayed).toBe(true);
  });

  it("Cairn lama tanpa rute cancel → 404 dengan pesan perlu Cairn skema 4", async () => {
    const r = await cancel({ alasan: ALASAN }, ada());
    expect(r.status).toBe(404);
    expect(r.body.error.pesan).toContain("skema 4");
  });

  it("respons Cairn bukan task dibatalkan → 502 upstream", async () => {
    const r = await cancel({ alasan: ALASAN }, { ...ada(), "POST /ledger/tasks/T-2/cancel": () => ok(task()) });
    expect(r.status).toBe(502);
  });

  it("task tak ada → 404; tanpa Idempotency-Key / lintas situs → ditolak sebelum Cairn", async () => {
    expect((await cancel({ alasan: ALASAN })).status).toBe(404);
    for (const headers of [
      { ...POST_HEADERS, "idempotency-key": "" },
      { ...POST_HEADERS, "sec-fetch-site": "cross-site" },
      { ...POST_HEADERS, "content-type": "text/plain" },
    ]) {
      const r = await cancel({ alasan: ALASAN }, ada(), headers);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.calls).toHaveLength(0);
    }
  });
});

describe("pemeriksaan Origin", () => {
  const waiting = { "GET /ledger/approvals/APR-1": () => ok(approval()) };

  it("Origin sama dengan Host → lolos (GET dan POST)", async () => {
    const g = await run("GET", "summary", { headers: { origin: "https://hermes-client.contoh.id", host: "hermes-client.contoh.id" } });
    expect(g.status).toBe(200);
    const p = await run("POST", "approvals/APR-1/decide", {
      headers: { ...POST_HEADERS, origin: "https://hermes-client.contoh.id", host: "Hermes-Client.contoh.id" },
      body: { keputusan: "setuju" },
      cairn: { ...waiting, "POST /ledger/approvals/APR-1/decide": () => ok(approval({ status: "decided", keputusan: "setuju" })) },
    });
    expect(p.status).toBe(200);
  });

  it("tanpa Origin → lolos; tanpa Host dipakai host dari URL request", async () => {
    expect((await run("GET", "summary")).status).toBe(200);
    expect((await run("GET", "summary", { headers: { origin: "http://localhost:3900" } })).status).toBe(200);
  });

  it("Origin ada tetapi beda → 403 sebelum Cairn (GET dan POST)", async () => {
    const asing = [
      "https://jahat.contoh.id",
      "https://hermes-client.contoh.id.jahat.id",
      "https://widget.contoh.id",
      "https://hermes-client.contoh.id:8443",
      "null",
      "bukan origin",
      "file://hermes-client.contoh.id",
    ];
    for (const origin of asing) {
      for (const [method, path] of [["GET", "overview"], ["POST", "approvals/APR-1/decide"]] as const) {
        const r = await run(method, path, {
          headers: { ...POST_HEADERS, origin, host: "hermes-client.contoh.id" },
          body: method === "POST" ? { keputusan: "setuju" } : undefined,
          cairn: waiting,
        });
        expect(r.status, `${method} ${origin}`).toBe(403);
        expect(r.body.error.kind).toBe("access");
        expect(r.calls).toHaveLength(0);
      }
    }
  });
});

describe("batas ukuran body POST", () => {
  const waiting = { "GET /ledger/approvals/APR-1": () => ok(approval()) };
  const req = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("http://localhost:3900/api/ledger/approvals/APR-1/decide", {
      method: "POST",
      headers: { ...POST_HEADERS, ...headers },
      body,
      duplex: "half",
    } as RequestInit);
  const send = async (r: Request) => {
    const { fetchImpl, calls } = fakeCairn(waiting);
    const res = await handleLedgerRequest(r, ["approvals", "APR-1", "decide"], { access: DEV, cairn: CAIRN, fetch: fetchImpl, timeoutMs: 100, log: () => {} });
    return { status: res.status, body: await res.json(), calls };
  };

  it("Content-Length > 16 KB → 413 tanpa membaca body atau memanggil Cairn", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(10));
      },
    });
    const r = await send(req(stream, { "content-length": String(MAX_BODY_BYTES + 1) }));
    expect(r.status).toBe(413);
    expect(r.body.error.kind).toBe("too-large");
    expect(r.calls).toHaveLength(0);
    expect(pulled).toBeLessThanOrEqual(1); // hanya prefetch bawaan stream
  });

  it("Content-Length tidak valid → 422", async () => {
    const r = await send(req("{}", { "content-length": "abc" }));
    expect(r.status).toBe(422);
    expect(r.calls).toHaveLength(0);
  });

  it("stream tanpa Content-Length dibatasi saat dibaca: berhenti begitu lewat 16 KB", async () => {
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(4096).fill(0x20)); // spasi: JSON valid bila tidak dibatasi
      },
      cancel() {
        cancelled = true;
      },
    });
    const r = await send(req(stream));
    expect(r.status).toBe(413);
    expect(r.calls).toHaveLength(0);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(7); // ±5 chunk + prefetch, bukan tak terbatas
  });

  it("Content-Length palsu (kecil) tidak meloloskan body besar", async () => {
    const r = await send(req(JSON.stringify({ keputusan: "setuju", catatan: "x".repeat(MAX_BODY_BYTES) }), { "content-length": "20" }));
    expect(r.status).toBe(413);
    expect(r.calls).toHaveLength(0);
  });

  it("batas dihitung dalam byte, bukan karakter", async () => {
    const catatan = "é".repeat(9000); // 9000 karakter, 18000 byte
    const r = await send(req(JSON.stringify({ keputusan: "setuju", catatan })));
    expect(r.status).toBe(413);
  });

  it("body tepat di bawah batas diproses normal (validasi biasa berlaku)", async () => {
    const body = JSON.stringify({ keputusan: "setuju", catatan: "x".repeat(MAX_BODY_BYTES - 100) });
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(MAX_BODY_BYTES);
    const r = await send(req(body));
    expect(r.status).toBe(422);
    expect(r.body.error.pesan).toBe("catatan maksimal 4000 karakter");
  });

  it("UTF-8 tidak valid → 422", async () => {
    const r = await send(req(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));
    expect(r.status).toBe(422);
    expect(r.calls).toHaveLength(0);
  });
});

describe("tidak ada kebocoran host / URL internal Cairn", () => {
  const INTERNAL = /127\.0\.0\.1|7421|localhost|10\.\d+\.\d+\.\d+|\.internal|cairn\.lan/i;

  it("Cairn tak terjangkau / timeout: pesan tidak menyebut host atau port", async () => {
    const down = await run("GET", "overview", {
      deps: {
        fetch: (async () => {
          throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:7421");
        }) as typeof fetch,
      },
    });
    expect(down.body.error).toEqual({ kind: "unreachable", pesan: "Cairn tidak terjangkau" });
    const slow = await run("GET", "summary", { cairn: { "GET /ledger/approvals?status=waiting": () => new Promise<Response>(() => {}) } });
    expect(slow.body.error.kind).toBe("timeout");
    expect(JSON.stringify([down.body, slow.body])).not.toMatch(INTERNAL);
  });

  it("pesan Cairn yang memuat URL, IP, atau host:port disaring (409, 403, 422, 5xx)", async () => {
    const bocor = "gagal ke http://10.0.3.7:7421/ledger/x, host cairn.lan:7421, 127.0.0.1:7421, localhost:7421, [::1]:7421";
    const hasil = await Promise.all([
      run("POST", "approvals/APR-1/decide", {
        headers: POST_HEADERS,
        body: { keputusan: "setuju" },
        cairn: { "GET /ledger/approvals/APR-1": () => ok(approval()), "POST /ledger/approvals/APR-1/decide": () => cairnError(409, "KONFLIK", bocor) },
      }),
      run("POST", "approvals/APR-1/decide", {
        headers: POST_HEADERS,
        body: { keputusan: "setuju" },
        cairn: { "GET /ledger/approvals/APR-1": () => ok(approval()), "POST /ledger/approvals/APR-1/decide": () => cairnError(422, "VALIDASI", bocor) },
      }),
      run("GET", "summary", { cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(403, "TERLARANG", bocor) } }),
      run("GET", "summary", { cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(500, "INTERNAL", bocor) } }),
    ]);
    for (const r of hasil) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.body)).not.toMatch(INTERNAL);
      expect(JSON.stringify(r.body)).not.toContain("://");
    }
    expect(hasil[0].body.error.pesan).toContain("[alamat disembunyikan]");
  });

  it("kode ledger tidak menyisipkan host/URL Cairn ke pesan (upstream.ts)", () => {
    const src = readFileSync(join(process.cwd(), "src", "lib", "ledger", "upstream.ts"), "utf8");
    expect(src).not.toMatch(/\$\{[^}]*\.(host|hostname|origin|href|port)\b[^}]*\}/);
  });
});

describe("tidak ada kebocoran token", () => {
  it("token yang dipantulkan Cairn atau galat fetch disaring", async () => {
    const r1 = await run("GET", "overview", {
      cairn: { "GET /ledger/approvals?status=waiting": () => cairnError(409, "KONFLIK", `token ${TOKEN} bocor`) },
    });
    expect(r1.body.error.pesan).toContain("[disembunyikan]");
    await run("GET", "summary", {
      deps: {
        fetch: (async () => {
          throw new Error(`gagal dengan Bearer ${TOKEN}`);
        }) as typeof fetch,
      },
    });
    await run("POST", "approvals/APR-1/decide", {
      headers: POST_HEADERS,
      body: { keputusan: "tolak", catatan: "x" },
      cairn: {
        "GET /ledger/approvals/APR-1": () => ok(approval()),
        "POST /ledger/approvals/APR-1/decide": () => cairnError(422, "VALIDASI", `Authorization: Bearer ${TOKEN}`),
      },
    });
  });

  it("tidak ada respons, header, atau log yang memuat token", () => {
    expect(seen.length).toBeGreaterThan(20);
    for (const s of [...seen, ...logs]) expect(s).not.toContain(TOKEN);
    for (const s of [...seen, ...logs]) expect(s).not.toContain(TOKEN.slice(0, 16));
  });

  it("kode client tidak mengimpor modul server ledger atau membaca CAIRN_TOKEN", () => {
    const root = join(process.cwd(), "src");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && !p.includes("__tests__")) files.push(p);
      }
    };
    walk(root);
    const serverOnly = /@\/lib\/ledger\/(upstream|handler|cf-access|overview)/;
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      if (/^\s*["']use client["']/.test(src)) {
        expect(src, f).not.toMatch(serverOnly);
        expect(src, f).not.toMatch(/CAIRN_TOKEN/);
      }
      if (src.includes("CAIRN_TOKEN_OWNER") && !f.endsWith(join("lib", "ledger", "upstream.ts"))) {
        // Hanya upstream.ts yang membaca env token (dokumentasi di komentar boleh).
        expect(src, f).not.toMatch(/process\.env\.CAIRN_TOKEN_OWNER|env\.CAIRN_TOKEN_OWNER/);
      }
    }
  });
});
