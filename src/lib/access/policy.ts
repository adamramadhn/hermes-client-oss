/**
 * Kebijakan autentikasi per path untuk `src/middleware.ts` (milestone MG).
 * Lihat docs/auth-rute.md untuk tabel tiap rute beserta alasannya.
 *
 * DEFAULT-DENY: path apa pun yang TIDAK ada di daftar pengecualian eksplisit
 * di bawah wajib JWT Cloudflare Access + allowlist email (diverifikasi di
 * aplikasi, bukan hanya di edge). Ini termasuk semua `/api/gw/*` (perintah ke
 * Hermes yang berjalan sebagai root; seneschal §10.3 B4, T5), halaman
 * (`/s/[id]` me-render transkrip di server), dan rute baru yang belum
 * diputuskan.
 *
 * Pengecualian dicocokkan PERSIS (bukan awalan), sehingga variasi path
 * (garis miring akhir, huruf besar, `..`, encoding) jatuh ke default
 * CF Access, yaitu gagal-tertutup.
 */

export type AksesRute =
  /** JWT Cloudflare Access + allowlist email (LEDGER_OWNER_EMAILS). */
  | "cf-access"
  /** Bearer token widget Android sendiri (src/lib/widget/auth.ts), diperiksa di handler rute. */
  | "bearer-widget"
  /** Bearer token pendaftaran link T3 (src/lib/t3/link-auth.ts), terpisah dari token widget, diperiksa di handler rute. */
  | "bearer-t3-link"
  /** Tanpa autentikasi aplikasi: tidak memuat data dan tidak menjalankan perintah. */
  | "publik";

/** Kelas akses bearer: token diperiksa di handler rute (`bearerMatches`), bukan CF Access. */
export type AksesBearer = Extract<AksesRute, "bearer-widget" | "bearer-t3-link">;

/**
 * Rute bearer persis → kelasnya. Tiap kelas punya berkas token sendiri
 * (widget: `pwa-widget-token`; link T3: `t3-link-token`), jadi bocornya satu
 * token tidak membuka rute kelas lain.
 */
export const RUTE_BEARER: ReadonlyMap<string, AksesBearer> = new Map<string, AksesBearer>([
  // Widget Android.
  ["/api/widget/summary", "bearer-widget"],
  ["/api/widget/action", "bearer-widget"],
  ["/api/widget/events", "bearer-widget"],
  // Agent Hermes (root, di host) mendaftarkan link sesi→thread T3 lewat loopback
  // dengan bearer token berkas 0600. Hanya menulis berkas link berukuran terbatas
  // (MAX_T3_LINKS); tidak meneruskan perintah ke Hermes. Gagal-tertutup tanpa token.
  ["/api/t3/link", "bearer-t3-link"],
]);

/** Path publik persis. Alasan per entri ada di docs/auth-rute.md. */
export const RUTE_PUBLIK: ReadonlySet<string> = new Set([
  // Probe deploy-swap.sh dari loopback tanpa JWT (restart_verify + ekor laporan,
  // juga saat rollback ke build lama). Hanya GET baca: ok/hasToken/version/ledgerPush.
  "/api/gw/health",
  // Aset PWA statis dari public/ (instal PWA, pendaftaran service worker).
  "/manifest.webmanifest",
  "/sw.js",
  "/favicon.ico",
  // HTML statis yang di-precache SW untuk ditampilkan saat origin 5xx.
  "/maintenance",
]);

/** Ikon statis di public/icons: satu segmen nama berkas aman, tanpa `..`. */
const IKON = /^\/icons\/[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.(?:png|svg|ico)$/;

/**
 * Aset build Next (`/_next/static/<buildId>/…`, chunk, CSS, font): nama hash,
 * tanpa data. Juga dipakai probe deploy (`_buildManifest.js`). Segmen `..`,
 * `.` tunggal, `%`, dan karakter lain ditolak → jatuh ke CF Access.
 */
const NEXT_STATIC = /^\/_next\/static\/(?:[A-Za-z0-9_~+-][A-Za-z0-9._~+-]*\/)*[A-Za-z0-9_~+-][A-Za-z0-9._~+-]*$/;

function asetStatis(pathname: string): boolean {
  if (pathname.split("/").some((seg) => seg === ".." || seg === ".")) return false;
  return IKON.test(pathname) || NEXT_STATIC.test(pathname);
}

export function aksesUntukPath(pathname: string): AksesRute {
  const bearer = RUTE_BEARER.get(pathname);
  if (bearer) return bearer;
  if (RUTE_PUBLIK.has(pathname) || asetStatis(pathname)) return "publik";
  return "cf-access";
}
