import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

/**
 * Validasi header `Cf-Access-Jwt-Assertion` untuk /api/ledger/*.
 *
 * - RS256 saja; `iss` = https://<CF_ACCESS_TEAM_DOMAIN>, `aud` memuat CF_ACCESS_AUD,
 *   exp/nbf dengan toleransi jam kecil.
 * - JWKS dari https://<team>/cdn-cgi/access/certs, di-cache oleh jose dan
 *   di-refetch bila `kid` tidak dikenal; fetch dibatasi timeout.
 * - Otorisasi: klaim `email` dari JWT yang SUDAH lolos verifikasi harus ada di
 *   LEDGER_OWNER_EMAILS. Email tidak pernah dibaca dari header lain (mis.
 *   Cf-Access-Authenticated-User-Email). Token tanpa `email` (service token)
 *   selalu ditolak. Klaim MENTAH harus lolos regex ASCII (tanpa trim) sebelum
 *   di-lowercase, sehingga karakter Unicode yang di-lowercase menjadi ASCII
 *   (mis. U+212A KELVIN SIGN → "k") atau BOM/NBSP tidak pernah dicocokkan.
 *   `email_verified` diterima HANYA bila true, "true", atau klaimnya tidak ada;
 *   nilai lain apa pun ("FALSE", "False", 0, "no", null, array, objek, …) → ditolak.
 * - Fail closed: konfigurasi kosong/tidak valid, JWKS tak terjangkau, atau error
 *   apa pun → ditolak. Kegagalan JWKS (tak terjangkau, timeout, HTTP bukan 200, isi
 *   rusak) → 503; token buruk → 401 (lihat `jwksTakTersedia`).
 * - Bypass dev HANYA bila LEDGER_DEV_BYPASS === "1" DAN NODE_ENV === "development"
 *   (keduanya persis). Bila diminta, bypass tetap DITOLAK (503) kalau
 *   CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, atau LEDGER_OWNER_EMAILS ter-set (dicek
 *   mentah; nilai apa pun, termasuk kosong: itu konfigurasi production), atau CAIRN_URL kosong/tidak valid/
 *   berport 7420. Blokir port 7420 hanya heuristik; batas sebenarnya adalah
 *   Cairn produksi hanya di loopback + token owner produksi tidak pernah ada
 *   di env dev. NODE_ENV saja bukan pengaman: `next start` mempertahankan
 *   NODE_ENV=development bila di-set di env. Kombinasi lain → aturan production.
 */

export const CF_HEADER = "cf-access-jwt-assertion";
export const CLOCK_TOLERANCE_S = 30;
export const JWKS_TIMEOUT_MS = 5_000;
export const DEV_ACTOR = "hermes-client-dev";

export interface CfAccessConfig {
  nodeEnv: string | undefined;
  /** Mentah dari CF_ACCESS_TEAM_DOMAIN (di-trim saat dipakai; ada atau tidaknya menentukan bypass). */
  teamDomain: string | undefined;
  /** Mentah dari CF_ACCESS_AUD (di-trim saat dipakai; ada atau tidaknya menentukan bypass). */
  aud: string | undefined;
  /** Mentah dari LEDGER_OWNER_EMAILS (dipisah koma). */
  ownerEmails: string | undefined;
  /** Mentah dari LEDGER_DEV_BYPASS; hanya "1" persis yang berarti minta bypass. */
  devBypass: string | undefined;
}

export type CfAccessResult =
  | { ok: true; actor: string; bypass: boolean }
  | { ok: false; status: 401 | 403 | 503; pesan: string };

export function cfAccessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CfAccessConfig {
  return {
    nodeEnv: env.NODE_ENV,
    teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
    aud: env.CF_ACCESS_AUD,
    ownerEmails: env.LEDGER_OWNER_EMAILS,
    devBypass: env.LEDGER_DEV_BYPASS,
  };
}

/** Port Cairn produksi; bypass dev tidak pernah boleh menyasar port ini. */
export const PROD_CAIRN_PORT = 7420;

/** Bypass diminta: LEDGER_DEV_BYPASS === "1" DAN NODE_ENV === "development" (persis). */
export const isDevBypass = (nodeEnv: string | undefined, devBypass: string | undefined): boolean =>
  nodeEnv === "development" && devBypass === "1";

/** Port efektif CAIRN_URL (default skema bila kosong); null bila URL kosong/tidak valid. */
export function cairnPort(cairnUrl: string | undefined): number | null {
  if (!cairnUrl) return null;
  try {
    const u = new URL(cairnUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * LEDGER_OWNER_EMAILS → set email huruf kecil. Null (= tolak semua) bila kosong,
 * hanya spasi/koma, atau ada SATU entri tidak valid (wildcard, domain saja, dll.).
 */
export function parseOwnerEmails(raw: string | undefined): ReadonlySet<string> | null {
  if (!raw) return null;
  const entries = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0 || !entries.every((e) => EMAIL.test(e))) return null;
  return new Set(entries);
}

/** "team.cloudflareaccess.com" atau "https://team.cloudflareaccess.com/" → origin https. */
export function teamOrigin(teamDomain: string): string | null {
  const raw = /^https?:\/\//i.test(teamDomain) ? teamDomain : `https://${teamDomain}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || !u.hostname || u.pathname.replace(/\/+$/, "") !== "") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Email (sudah tervalidasi allowlist) → `owner:<email>`; karakter di luar [A-Za-z0-9._@+-] → `_`. */
export function actorFromEmail(email: string): string {
  return `owner:${email.replace(/[^A-Za-z0-9._@+-]/g, "_").slice(0, 120)}`;
}

const remoteSets = new Map<string, JWTVerifyGetKey>();

function remoteJwks(origin: string): JWTVerifyGetKey {
  let set = remoteSets.get(origin);
  if (!set) {
    set = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", origin), {
      timeoutDuration: JWKS_TIMEOUT_MS,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
    remoteSets.set(origin, set);
  }
  return set;
}

/**
 * Email dari payload terverifikasi, atau null bila tidak boleh dipakai:
 * klaim bukan string, gagal regex ASCII pada nilai MENTAH (tanpa trim), atau
 * `email_verified` ada tetapi bukan true / "true" persis. Lowercase baru
 * dilakukan setelah lolos regex, jadi hanya huruf ASCII yang dilipat.
 */
export function claimEmail(payload: Record<string, unknown>): string | null {
  const raw = payload.email;
  if (typeof raw !== "string" || !EMAIL.test(raw)) return null;
  if (Object.hasOwn(payload, "email_verified")) {
    const verified = payload.email_verified;
    if (verified !== true && verified !== "true") return null;
  }
  return raw.toLowerCase();
}

/**
 * Kegagalan di sisi JWKS (bukan token) → 503, bukan 401: 401 membuat PWA menampilkan overlay
 * login berulang dan pemantauan 503 tidak menyala (review #15).
 * - bukan JOSEError: fetch gagal (DNS, koneksi ditolak, TLS);
 * - `JWKSTimeout`;
 * - `JWKSInvalid`: isi JWKS rusak / bukan kunci publik;
 * - `JOSEError` DASAR (bukan subkelas): jose `remote.js` melemparnya untuk HTTP bukan 200
 *   ("Expected 200 OK …") dan JSON JWKS tak terurai. Kesalahan token selalu subkelas
 *   (`JWSInvalid`, `JWTExpired`, `JOSEAlgNotAllowed`, `JWKSNoMatchingKey`, …) → tetap 401.
 * `JWKSMultipleMatchingKeys` tetap 401: bisa dipicu token tanpa `kid` buatan penyerang.
 */
export function jwksTakTersedia(e: unknown): boolean {
  if (!(e instanceof errors.JOSEError)) return true;
  if (e instanceof errors.JWKSTimeout || e instanceof errors.JWKSInvalid) return true;
  return Object.getPrototypeOf(e) === errors.JOSEError.prototype;
}

const DENY: CfAccessResult = { ok: false, status: 401, pesan: "akses ditolak: token Cloudflare Access tidak ada atau tidak valid" };
const FORBIDDEN: CfAccessResult = { ok: false, status: 403, pesan: "akses ditolak: akun tidak diizinkan untuk ledger" };

export async function verifyCfAccess(
  headers: Headers,
  config: CfAccessConfig,
  deps: { jwks?: (origin: string) => JWTVerifyGetKey; cairnUrl?: string } = {}
): Promise<CfAccessResult> {
  if (isDevBypass(config.nodeEnv, config.devBypass)) {
    // Env production yang ter-set (bahkan kosong) → bypass tidak pernah lolos.
    if (config.teamDomain !== undefined || config.aud !== undefined || config.ownerEmails !== undefined) {
      return {
        ok: false,
        status: 503,
        pesan: "bypass dev ditolak: CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD / LEDGER_OWNER_EMAILS ter-set (konfigurasi production)",
      };
    }
    const port = cairnPort(deps.cairnUrl);
    if (port === null) {
      return { ok: false, status: 503, pesan: "bypass dev ditolak: CAIRN_URL kosong atau tidak valid" };
    }
    if (port === PROD_CAIRN_PORT) {
      return { ok: false, status: 503, pesan: "bypass dev ditolak: CAIRN_URL menunjuk Cairn produksi" };
    }
    return { ok: true, actor: DEV_ACTOR, bypass: true };
  }

  const teamDomain = config.teamDomain?.trim();
  const origin = teamDomain ? teamOrigin(teamDomain) : null;
  const aud = config.aud?.trim();
  const owners = parseOwnerEmails(config.ownerEmails);
  if (!origin || !aud || !owners) {
    return { ok: false, status: 503, pesan: "Cloudflare Access / LEDGER_OWNER_EMAILS belum dikonfigurasi di server" };
  }

  const token = headers.get(CF_HEADER)?.trim();
  if (!token) return DENY;

  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(token, (deps.jwks ?? remoteJwks)(origin), {
      algorithms: ["RS256"],
      issuer: origin,
      audience: aud,
      clockTolerance: CLOCK_TOLERANCE_S,
      requiredClaims: ["exp", "iat"],
    }));
  } catch (e) {
    // JWKS tidak tersedia → 503 (tetap menolak; dipantau). Token buruk → 401.
    if (jwksTakTersedia(e)) return { ok: false, status: 503, pesan: "verifikasi Cloudflare Access tidak tersedia" };
    return DENY;
  }

  // Hanya dari klaim JWT yang sudah terverifikasi. Tanpa email (service token) → tolak.
  const email = claimEmail(payload);
  if (!email || !owners.has(email)) return FORBIDDEN;
  return { ok: true, actor: actorFromEmail(email), bypass: false };
}
