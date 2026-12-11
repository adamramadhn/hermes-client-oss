import type { JWTVerifyGetKey } from "jose";

import { cfAccessConfigFromEnv, verifyCfAccess, type CfAccessConfig } from "@/lib/ledger/cf-access";
import { buildOverview, buildSummary, decideApproval } from "@/lib/ledger/overview";
import { IDEMPOTENCY_KEY, matchLedgerRoute } from "@/lib/ledger/policy";
import { cancelTask } from "@/lib/ledger/task-cancel";
import type { LedgerError, LedgerErrorKind, LedgerPushStatus } from "@/lib/ledger/types";
import { cairnConfigFromEnv, createCairnClient, redact, scrubInternal, type CairnConfig } from "@/lib/ledger/upstream";

/**
 * KHUSUS SERVER. Inti route /api/ledger/[...path]: Cloudflare Access →
 * allowlist → anti-CSRF (POST) → Cairn. Dipisah dari file route agar bisa
 * diuji dengan Request/Response biasa.
 */

export interface LedgerHandlerDeps {
  access?: CfAccessConfig;
  cairn?: CairnConfig;
  fetch?: typeof fetch;
  jwks?: (origin: string) => JWTVerifyGetKey;
  timeoutMs?: number;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Status pemantau push approval (bawaan: env + file detak). */
  pushStatus?: () => Promise<LedgerPushStatus>;
}

async function defaultPushStatus(): Promise<LedgerPushStatus> {
  const { currentPushStatus } = await import("@/lib/ledger-push/status");
  return currentPushStatus();
}

const STATUS: Record<LedgerErrorKind, number> = {
  access: 401,
  "access-config": 503,
  config: 503,
  unreachable: 502,
  timeout: 504,
  auth: 502,
  forbidden: 502,
  notfound: 404,
  conflict: 409,
  validation: 422,
  "too-large": 413,
  upstream: 502,
};

/** Batas body POST /decide dan /cancel. Catatan maks 4000 karakter, jadi 16 KB lebih dari cukup. */
export const MAX_BODY_BYTES = 16 * 1024;

type BodyRead = { ok: true; text: string } | { ok: false; kind: "too-large" | "validation" };

/**
 * Membaca body dengan batas byte SAAT membaca stream (tidak percaya
 * Content-Length saja, yang bisa absen pada chunked). Berhenti dan membatalkan
 * stream begitu batas terlewati; UTF-8 tidak valid → validation.
 */
async function readBodyCapped(req: Request, max: number): Promise<BodyRead> {
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return { ok: false, kind: "too-large" };
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(buf) };
  } catch {
    return { ok: false, kind: "validation" };
  }
}

const NO_STORE = { "cache-control": "no-store" };

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

function fail(error: LedgerError, secrets: readonly (string | undefined)[]): Response {
  return json(STATUS[error.kind], {
    error: {
      kind: error.kind,
      pesan: scrubInternal(redact(error.pesan, secrets)),
      ...(error.aturan ? { aturan: error.aturan } : {}),
    },
  });
}

/**
 * Origin yang ADA harus sama dengan host aplikasi (header Host; nginx meneruskan
 * `Host $host`). Origin absen boleh (GET same-origin, klien non-browser);
 * "null" atau tak terurai → ditolak. Berlaku untuk semua metode.
 */
export function originAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  let host = req.headers.get("host");
  if (!host) {
    try {
      host = new URL(req.url).host;
    } catch {
      return false;
    }
  }
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    return u.host.toLowerCase() === host.trim().toLowerCase();
  } catch {
    return false;
  }
}

export async function handleLedgerRequest(req: Request, segments: readonly string[], deps: LedgerHandlerDeps = {}): Promise<Response> {
  const access = deps.access ?? cfAccessConfigFromEnv();
  const cairn = deps.cairn ?? cairnConfigFromEnv();
  const log = deps.log ?? ((m: string) => console.warn(m));
  const secrets = [cairn.token];

  const who = await verifyCfAccess(req.headers, access, { jwks: deps.jwks, cairnUrl: cairn.url });
  if (!who.ok) {
    log(`[ledger] akses ditolak (${who.status})`);
    // 401 token tidak valid, 403 email di luar LEDGER_OWNER_EMAILS, 503 konfigurasi/JWKS.
    const kind = who.status === 503 ? "access-config" : "access";
    return json(who.status, { error: { kind, pesan: redact(who.pesan, secrets) } });
  }

  const match = matchLedgerRoute(req.method, segments);
  if (!match.ok) {
    return json(match.status, { error: { kind: "notfound", pesan: match.status === 405 ? "metode tidak diizinkan" : "rute tidak ada" } });
  }
  const route = match.route;
  if (!originAllowed(req)) {
    log(`[ledger] Origin ditolak`);
    return json(403, { error: { kind: "access", pesan: "Origin tidak cocok dengan host aplikasi" } });
  }
  const client = createCairnClient(cairn, { fetch: deps.fetch, timeoutMs: deps.timeoutMs, actor: who.actor });

  let result;
  if (route.kind === "push-status") {
    // Lokal: tidak memanggil Cairn. Hanya untuk owner yang sudah lolos akses di atas.
    const status = await (deps.pushStatus ?? defaultPushStatus)();
    return json(200, { ...status, ringkas: redact(status.ringkas, secrets) });
  }
  if (route.kind === "overview") result = await buildOverview(client, deps.now);
  else if (route.kind === "summary") result = await buildSummary(client, deps.now);
  else {
    // Anti-CSRF: browser lintas situs tidak bisa mengirim JSON + header khusus
    // tanpa preflight CORS (yang tidak kita jawab).
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
      return fail({ kind: "access", pesan: "permintaan lintas situs ditolak" }, secrets);
    }
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return fail({ kind: "validation", pesan: "content-type harus application/json" }, secrets);
    }
    const key = req.headers.get("idempotency-key") ?? "";
    if (!IDEMPOTENCY_KEY.test(key)) return fail({ kind: "validation", pesan: "Idempotency-Key wajib (8–128 karakter aman)" }, secrets);
    const declared = req.headers.get("content-length");
    if (declared !== null) {
      if (!/^\d{1,15}$/.test(declared.trim())) return fail({ kind: "validation", pesan: "Content-Length tidak valid" }, secrets);
      if (Number(declared) > MAX_BODY_BYTES) {
        return fail({ kind: "too-large", pesan: `body melebihi ${MAX_BODY_BYTES} byte` }, secrets);
      }
    }
    const raw = await readBodyCapped(req, MAX_BODY_BYTES);
    if (!raw.ok) {
      return fail(
        raw.kind === "too-large"
          ? { kind: "too-large", pesan: `body melebihi ${MAX_BODY_BYTES} byte` }
          : { kind: "validation", pesan: "body bukan UTF-8 yang valid" },
        secrets
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.text);
    } catch {
      return fail({ kind: "validation", pesan: "body bukan JSON yang valid" }, secrets);
    }
    result =
      route.kind === "decide"
        ? await decideApproval(client, route.id, body, key, who.actor)
        : await cancelTask(client, route.id, body, key);
  }

  if (!result.ok) {
    log(`[ledger] ${route.kind} gagal: ${result.error.kind}`);
    return fail(result.error, secrets);
  }
  return json(200, result.data);
}
