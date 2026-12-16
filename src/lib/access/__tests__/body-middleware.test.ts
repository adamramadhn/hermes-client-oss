/**
 * Regresi 500 "Response body object should not be disturbed or locked" pada upload
 * (/api/gw/attach, /api/gw/audio/transcribe) di balik middleware Node.
 *
 * Jalur permintaan direplikasi dengan modul Next ASLI, urutannya sama dengan
 * next-server.js `runMiddleware` (runtime nodejs):
 *   getCloneableBody(IncomingMessage) → adapter(middleware, body: cloneBodyStream())
 *   → finally finalize() → NextRequestAdapter.fromNodeNextRequest → handler membaca formData.
 * Next 15.5.x memanggil finalize() TANPA await (balapan: handler bisa membaca body yang
 * "disturbed"); Next 16.x meng-await-nya (`await requestData.body.finalize()`). Harness
 * mereplikasi KEDUA perilaku (`finalizeDiAwait`); perilaku aktif = versi Next terpasang.
 * Server HTTP di unix socket (tanpa TCP loopback). Body dikirim bertahap sehingga belum
 * selesai saat middleware kembali (kasus HP: unggahan beberapa MB lebih lama dari guard).
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { NextResponse, type NextRequest } from "next/server";

import { BATAS_BODY_MIDDLEWARE, habiskanBody } from "@/lib/access/body-middleware";
import { guardRequest, type GuardDeps } from "@/lib/access/guard";
import { prosesMiddleware } from "@/lib/access/middleware-inti";
import { CF_HEADER, type CfAccessConfig } from "@/lib/ledger/cf-access";

const req = createRequire(import.meta.url);
type Clonable = { cloneBodyStream(): NodeJS.ReadableStream; finalize(): Promise<void> };
const { getCloneableBody } = req("next/dist/server/body-streams") as {
  getCloneableBody(r: http.IncomingMessage, limit?: number): Clonable;
};
const { adapter } = req("next/dist/server/web/adapter") as {
  adapter(p: unknown): Promise<{ response: Response }>;
};
const { NodeNextRequest } = req("next/dist/server/base-http/node") as {
  NodeNextRequest: new (r: http.IncomingMessage) => unknown;
};
const { NextRequestAdapter } = req("next/dist/server/web/spec-extension/adapters/next-request") as {
  NextRequestAdapter: { fromNodeNextRequest(r: unknown, s: AbortSignal): Request };
};

const TEAM = "tim.cloudflareaccess.com";
const AUD = "aud-tag-body";
const OWNER = "pemilik@contoh.id";
const PROD: CfAccessConfig = { nodeEnv: "production", teamDomain: TEAM, aud: AUD, ownerEmails: OWNER, devBypass: undefined };

let token = "";
let deps: GuardDeps;
let dir = "";
let sock = "";
let server: http.Server;
let middlewareAktif: (r: NextRequest) => Promise<Response>;

/** Middleware sebelum perbaikan MG: guard saja, body tidak disentuh. */
const middlewareLama = async (r: NextRequest) => {
  const g = await guardRequest(r.nextUrl.pathname, r.headers, deps);
  return g.ok ? NextResponse.next() : g.response;
};
const middlewareBaru = (r: NextRequest) => prosesMiddleware(r, deps);

/**
 * Next >= 16: next-server.js meng-await finalize() sebelum rute berjalan, jadi body sudah
 * diganti salinan penuh saat handler membaca. Next 15.x: tidak di-await (balapan).
 * Ditentukan dari versi Next terpasang agar harness mengikuti perilaku yang sebenarnya.
 */
const finalizeDiAwait = Number(req("next/package.json").version.split(".")[0]) >= 16;

/** Seperti next-server.js runMiddleware (runtime nodejs). */
async function runMiddleware(r: http.IncomingMessage, body: Clonable, signal: AbortSignal) {
  const adaBody = r.method !== "GET" && r.method !== "HEAD";
  try {
    return await adapter({
      handler: middlewareAktif,
      page: "middleware",
      request: {
        headers: r.headers,
        method: r.method,
        nextConfig: {},
        url: `http://localhost${r.url}`,
        page: { name: "/middleware" },
        body: adaBody ? body.cloneBodyStream() : undefined,
        signal,
      },
    });
  } finally {
    if (adaBody) {
      if (finalizeDiAwait) await body.finalize();
      else body.finalize().catch(() => {});
    }
  }
}

async function layani(r: http.IncomingMessage, res: http.ServerResponse) {
  const ctrl = new AbortController();
  const body = getCloneableBody(r, BATAS_BODY_MIDDLEWARE);
  try {
    const { response } = await runMiddleware(r, body, ctrl.signal);
    if (response.headers.get("x-middleware-next") !== "1") {
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
      return;
    }
    // Handler rute: NextRequest dari permintaan Node, lalu formData (seperti /api/gw/attach).
    const nr = NextRequestAdapter.fromNodeNextRequest(new NodeNextRequest(r), ctrl.signal);
    const form = await nr.formData();
    const file = form.get("file") as File;
    const h = createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ sha: h, size: file.size, sesi: form.get("session_id") }));
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ galat: String(e) }));
  }
}

function multipart(file: Buffer) {
  const b = `----uji${randomBytes(8).toString("hex")}`;
  const kepala = Buffer.from(
    `--${b}\r\ncontent-disposition: form-data; name="session_id"\r\n\r\ns1\r\n` +
      `--${b}\r\ncontent-disposition: form-data; name="file"; filename="a.png"\r\ncontent-type: image/png\r\n\r\n`
  );
  const ekor = Buffer.from(`\r\n--${b}--\r\n`);
  return { tipe: `multipart/form-data; boundary=${b}`, body: Buffer.concat([kepala, file, ekor]) };
}

interface Kirim {
  file: Buffer;
  jwt?: string;
  /** Jeda antar potongan 64 KiB (ms); 0 = sekaligus. */
  jeda?: number;
  chunked?: boolean;
}

/** POST ke /api/gw/attach; `terkirim`/`total` = byte body yang sudah ditulis klien PADA SAAT respons tiba. */
function kirim(o: Kirim): Promise<{ status: number; json: Record<string, unknown>; terkirim: number; total: number }> {
  const { tipe, body } = multipart(o.file);
  return new Promise((resolve, reject) => {
    let terkirim = 0;
    const headers: Record<string, string> = { "content-type": tipe };
    if (o.jwt) headers[CF_HEADER] = o.jwt;
    if (!o.chunked) headers["content-length"] = String(body.length);
    const q = http.request({ socketPath: sock, method: "POST", path: "/api/gw/attach", headers }, (res) => {
      const sudah = terkirim;
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(parts).toString() || "{}"), terkirim: sudah, total: body.length })
      );
    });
    q.on("error", (e: NodeJS.ErrnoException) => (e.code === "EPIPE" || e.code === "ECONNRESET" ? undefined : reject(e)));
    const POTONG = 64 * 1024;
    let i = 0;
    const tulis = () => {
      if (q.destroyed) return;
      if (i >= body.length) {
        q.end();
        return;
      }
      const akhir = o.jeda ? i + POTONG : body.length;
      q.write(body.subarray(i, akhir));
      terkirim = Math.min(akhir, body.length);
      i = akhir;
      setTimeout(tulis, o.jeda ?? 0);
    };
    tulis();
  });
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  deps = { access: PROD, jwks: () => createLocalJWKSet({ keys: [jwk] }), cairnUrl: undefined, log: () => {} };
  const now = Math.floor(Date.now() / 1000);
  token = await new SignJWT({ email: OWNER })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(`https://${TEAM}`)
    .setAudience([AUD])
    .setIssuedAt(now - 10)
    .setExpirationTime(now + 600)
    .sign(kp.privateKey);
  dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-body-"));
  sock = path.join(dir, "s");
  server = http.createServer((r, res) => void layani(r, res));
  await new Promise<void>((ok) => server.listen(sock, ok));
});

afterAll(async () => {
  await new Promise((ok) => server.close(ok));
  rmSync(dir, { recursive: true, force: true });
});

describe("upload di balik middleware Node", () => {
  it(
    finalizeDiAwait
      ? "guard saja (Next >= 16, finalize di-await): body yang belum selesai tetap utuh"
      : "SEBELUM perbaikan (guard saja, Next 15): body yang belum selesai → 500 'disturbed or locked'",
    async () => {
      middlewareAktif = middlewareLama;
      const f = randomBytes(600 * 1024);
      const r = await kirim({ file: f, jwt: token, jeda: 5 });
      if (finalizeDiAwait) {
        expect(r.status).toBe(200);
        expect(r.json).toEqual({ sha: sha(f), size: f.length, sesi: "s1" });
      } else {
        expect(r.status).toBe(500);
        expect(String(r.json.galat)).toMatch(/disturbed or locked/);
      }
    }
  );

  it("body lambat (≈HP): handler menerima berkas utuh (sha256 sama)", async () => {
    middlewareAktif = middlewareBaru;
    const f = randomBytes(600 * 1024);
    const r = await kirim({ file: f, jwt: token, jeda: 5 });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ sha: sha(f), size: f.length, sesi: "s1" });
  });

  it("5 MB sekaligus dan 3 MB chunked tanpa Content-Length: utuh", async () => {
    middlewareAktif = middlewareBaru;
    const f = randomBytes(5 * 1024 * 1024);
    expect((await kirim({ file: f, jwt: token })).json).toEqual({ sha: sha(f), size: f.length, sesi: "s1" });
    const g = randomBytes(3 * 1024 * 1024);
    const r = await kirim({ file: g, jwt: token, chunked: true, jeda: 1 });
    expect(r.json).toEqual({ sha: sha(g), size: g.length, sesi: "s1" });
  });

  it("JWT valid + body di atas batas (Content-Length) → 413 lewat prosesMiddleware", async () => {
    middlewareAktif = middlewareBaru;
    const r = await kirim({ file: randomBytes(BATAS_BODY_MIDDLEWARE + 1024 * 1024), jwt: token });
    expect(r.status).toBe(413);
    expect(r.json).toMatchObject({ ok: false, error: { kind: "body" } });
  });

  it("JWT valid + body di atas batas tanpa Content-Length (chunked) → 413 lewat prosesMiddleware", async () => {
    middlewareAktif = middlewareBaru;
    const r = await kirim({ file: randomBytes(BATAS_BODY_MIDDLEWARE + 1024 * 1024), jwt: token, chunked: true });
    expect(r.status).toBe(413);
    expect(r.json).toMatchObject({ ok: false, error: { kind: "body" } });
  });

  it(
    finalizeDiAwait
      ? "tanpa JWT: 401 baru tiba SETELAH seluruh body terkirim (Next >= 16 meng-await finalize)"
      : "tanpa JWT: 401 SEBELUM body selesai dikirim (Next 15: guard tidak menunggu body)",
    async () => {
      middlewareAktif = middlewareBaru;
      const r = await kirim({ file: randomBytes(1024 * 1024), jeda: 10 });
      expect(r.status).toBe(401);
      // Diukur saat respons tiba (bukan setelah byte terakhir): Next 16 → body penuh; Next 15 → sebagian.
      if (finalizeDiAwait) expect(r.terkirim).toBe(r.total);
      else expect(r.terkirim).toBeLessThan(r.total);
    }
  );
});

describe("habiskanBody", () => {
  const P = "/api/gw/attach";
  const aliran = (bytes: number[]) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const n of bytes) c.enqueue(new Uint8Array(n));
        c.close();
      },
    });
  const post = (body: ReadableStream<Uint8Array> | null, cl?: string) =>
    new Request("http://n/x", {
      method: "POST",
      body,
      headers: cl === undefined ? {} : { "content-length": cl },
      duplex: "half",
    } as RequestInit);

  it("GET/HEAD atau tanpa body → lanjut", async () => {
    expect(await habiskanBody(new Request("http://n/x"), P)).toBeNull();
    expect(await habiskanBody(post(null), P)).toBeNull();
  });

  it("Content-Length di atas batas → 413 tanpa membaca body", async () => {
    let dibaca = false;
    const s = new ReadableStream<Uint8Array>({ pull: () => void (dibaca = true) }, { highWaterMark: 0 });
    const r = await habiskanBody(post(s, String(101)), P, 100);
    expect(r?.status).toBe(413);
    expect(await r?.json()).toMatchObject({ ok: false, reason: expect.stringMatching(/terlalu besar/) });
    expect(dibaca).toBe(false);
  });

  it("Content-Length tidak cocok dengan body (terpotong) → 400", async () => {
    expect((await habiskanBody(post(aliran([10]), "20"), P))?.status).toBe(400);
    expect(await habiskanBody(post(aliran([10, 10]), "20"), P)).toBeNull();
  });

  it("tanpa Content-Length: mendekati batas tee (salinan terpotong Next) → 413", async () => {
    const M = 1024 * 1024;
    expect((await habiskanBody(post(aliran([2 * M + 1])), P, 3 * M))?.status).toBe(413);
    expect(await habiskanBody(post(aliran([2 * M])), P, 3 * M)).toBeNull();
    expect(await habiskanBody(post(aliran([M])), P, 3 * M)).toBeNull();
  });

  it("body galat saat dibaca → 400 (bukan 500)", async () => {
    const s = new ReadableStream<Uint8Array>({ pull: (c) => c.error(new Error("putus")) });
    const r = await habiskanBody(post(s), P);
    expect(r?.status).toBe(400);
  });
});
