import type { JWTVerifyGetKey } from "jose";

import { aksesUntukPath, type AksesRute } from "@/lib/access/policy";
import { cfAccessConfigFromEnv, isDevBypass, verifyCfAccess, type CfAccessConfig } from "@/lib/ledger/cf-access";

/**
 * KHUSUS SERVER. Gerbang autentikasi aplikasi yang dijalankan `src/middleware.ts`
 * untuk SETIAP permintaan (milestone MG): path → kebijakan (policy.ts) →
 * verifikasi JWT Cloudflare Access + allowlist memakai ulang
 * `verifyCfAccess` (modul yang sama dengan /api/ledger, env yang sama:
 * CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, LEDGER_OWNER_EMAILS).
 *
 * Gagal-tertutup: konfigurasi kosong/tidak valid atau JWKS tak terjangkau → 503;
 * header hilang / token tidak valid → 401; email di luar allowlist → 403.
 * Permintaan dari loopback (127.0.0.1:3900 langsung, tanpa nginx/Cloudflare)
 * TIDAK diperlakukan istimewa: tanpa JWT sah tetap ditolak (seneschal B4).
 *
 * Verifikasi hanya membaca header, tidak pernah body, jadi SSE/streaming
 * (`/api/gw/stream`, `/api/gw/stream/speak/[id]`) diteruskan apa adanya.
 *
 * Bypass dev (`LEDGER_DEV_BYPASS=1` + `NODE_ENV=development`, aturan cf-access.ts)
 * di luar `/api/ledger/` DIPERKETAT (MG-2 S1): penjaga `CAIRN_URL` ≠ :7420 hanya
 * melindungi Cairn, padahal path lain memerintah Hermes (`/api/gw/*`, halaman
 * SSR) atau membaca/menulis berkas host (`/api/artifact`, `/api/vault`). Karena
 * itu bypass untuk path selain `/api/ledger/` ditolak 503 bila `GATEWAY_TOKEN`
 * ter-set (nilai apa pun, termasuk kosong) ATAU proses berjalan sebagai root.
 * `/api/ledger/` tetap memakai aturan bypass ledger apa adanya.
 */

export interface GuardDeps {
  access?: CfAccessConfig;
  /** CAIRN_URL (untuk penjaga bypass dev yang sama dengan /api/ledger). */
  cairnUrl?: string;
  jwks?: (origin: string) => JWTVerifyGetKey;
  log?: (msg: string) => void;
  /** GATEWAY_TOKEN mentah (undefined = tidak ter-set). Bawaan: process.env. */
  gatewayToken?: string | undefined;
  /** uid proses (undefined = tak diketahui, mis. Windows). Bawaan: process.getuid(). */
  uid?: number | undefined;
}

/** Path ledger (route /api/ledger/[...path]); peka huruf seperti routing Next. */
const pathLedger = (pathname: string) => pathname.startsWith("/api/ledger/");

/** Alasan bypass dev ditolak untuk path non-ledger, atau null bila boleh. */
function bypassNonLedgerDitolak(deps: GuardDeps): string | null {
  const token = "gatewayToken" in deps ? deps.gatewayToken : process.env.GATEWAY_TOKEN;
  if (token !== undefined) {
    return "bypass dev ditolak di luar /api/ledger: GATEWAY_TOKEN ter-set (bisa memerintah Hermes)";
  }
  const uid = "uid" in deps ? deps.uid : typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid === 0) return "bypass dev ditolak di luar /api/ledger: proses berjalan sebagai root";
  return null;
}

export type GuardResult =
  | { ok: true; akses: AksesRute; actor?: string }
  | { ok: false; akses: "cf-access"; response: Response };

const NO_STORE = { "cache-control": "no-store" } as const;

function tolak(pathname: string, status: 401 | 403 | 503, pesan: string): Response {
  // Tidak peka huruf: `/API/gw/x` (tidak di-route Next, tetap ditolak) juga dapat body JSON.
  const p = pathname.toLowerCase();
  if (p === "/api" || p.startsWith("/api/")) {
    const kind = status === 503 ? "access-config" : "access";
    // `reason` untuk klien /api/gw (bentuk { ok, reason }), `error` untuk klien /api/ledger.
    return Response.json({ ok: false, reason: pesan, error: { kind, pesan } }, { status, headers: NO_STORE });
  }
  return new Response(`${pesan}\n`, {
    status,
    headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" },
  });
}

export async function guardRequest(pathname: string, headers: Headers, deps: GuardDeps = {}): Promise<GuardResult> {
  const akses = aksesUntukPath(pathname);
  // Publik: tanpa data/perintah. Bearer (widget, link T3): handler rute memeriksa token sendiri.
  if (akses !== "cf-access") return { ok: true, akses };

  const access = deps.access ?? cfAccessConfigFromEnv();
  const log = deps.log ?? ((m: string) => console.warn(m));
  if (isDevBypass(access.nodeEnv, access.devBypass) && !pathLedger(pathname)) {
    const alasan = bypassNonLedgerDitolak(deps);
    if (alasan) {
      log(`[akses] ditolak (503) ${pathname.slice(0, 200)}: ${alasan}`);
      return { ok: false, akses, response: tolak(pathname, 503, alasan) };
    }
  }
  const cairnUrl = "cairnUrl" in deps ? deps.cairnUrl : process.env.CAIRN_URL?.trim() || undefined;
  const who = await verifyCfAccess(headers, access, { jwks: deps.jwks, cairnUrl });
  if (who.ok) return { ok: true, akses, actor: who.actor };

  log(`[akses] ditolak (${who.status}) ${pathname.slice(0, 200)}`);
  // Pesan 403 bawaan modul menyebut ledger; di luar /api/ledger pakai pesan umum.
  const pesan =
    who.status === 403 && !pathLedger(pathname) ? "akses ditolak: akun tidak diizinkan" : who.pesan;
  return { ok: false, akses, response: tolak(pathname, who.status, pesan) };
}
