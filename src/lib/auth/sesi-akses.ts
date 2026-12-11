/**
 * Deteksi "sesi Cloudflare Access habis" di browser, dibedakan dari gangguan jaringan atau
 * galat gateway (sebelumnya semua tampil sebagai "gateway unreachable").
 *
 * Bentuk sesi habis yang terlihat klien:
 * - edge Access mengalihkan ke `https://<tim>.cloudflareaccess.com/…`: fetch biasa mengikutinya
 *   (`response.redirected`) bila CORS mengizinkan, tetapi lebih sering MELEMPAR TypeError
 *   (redirect lintas-origin tanpa CORS) sehingga tampak persis seperti offline;
 * - `redirect: "manual"` → `response.type === "opaqueredirect"`;
 * - 401 dari middleware MG (`{ ok: false, error: { kind: "access" } }`) atau 401 polos edge.
 *
 * 401 JSON tanpa `error.kind === "access"` (kind lain, tanpa kind, JSON rusak) bukan sesi habis. Karena fetch yang melempar
 * tidak membawa status, `sesiHabisSetelahGagalJaringan` menjalankan satu probe `redirect: "manual"`
 * ke `/api/build-id` (dilindungi edge + middleware, murah): redirect/401 akses → sesi habis; probe
 * yang juga melempar → benar-benar tak terjangkau.
 */

export const AUTH_EXPIRED_EVENT = "hermes:auth-expired";

/** Pesan tunggal untuk pengguna (overlay, alasan gagal, daftar sesi). */
export const PESAN_SESI_HABIS = "Sesi login habis — muat ulang untuk masuk lagi";

export const isSesiHabisReason = (reason: unknown): boolean => reason === PESAN_SESI_HABIS;

export function isCfLoginUrl(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

type ResponsMinimal = Pick<Response, "status" | "type" | "redirected" | "url" | "headers"> & {
  clone(): { json(): Promise<unknown> };
};

/** Respons ini berarti sesi Access habis (bukan galat gateway/aplikasi)? */
export async function sesiHabisDariRespons(res: ResponsMinimal): Promise<boolean> {
  if (res.type === "opaqueredirect") return true;
  if (res.redirected && isCfLoginUrl(res.url)) return true;
  if (res.status !== 401) return false;
  // 401 polos (bukan JSON) dari edge Access → sesi habis.
  const ct = res.headers?.get?.("content-type") ?? "";
  if (!ct.includes("json")) return true;
  // 401 JSON: HANYA `error.kind === "access"` (middleware MG / ledger) yang berarti sesi habis. Tanpa
  // `kind`, kind lain, atau JSON tak terurai = galat aplikasi biasa (jangan sembunyikan di balik overlay).
  try {
    const body = (await res.clone().json()) as { error?: { kind?: unknown } } | null;
    return !!body && typeof body === "object" && body.error?.kind === "access";
  } catch {
    return false;
  }
}

let probeBerjalan: Promise<boolean> | null = null;

/**
 * Dipanggil setelah fetch/EventSource gagal tanpa status: apakah penyebabnya sesi habis?
 * Probe dibagi antar-pemanggil yang bersamaan (satu permintaan per gelombang kegagalan).
 */
export function sesiHabisSetelahGagalJaringan(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!probeBerjalan) {
    probeBerjalan = (async () => {
      try {
        const res = await fetchImpl("/api/build-id", { cache: "no-store", redirect: "manual", credentials: "same-origin" });
        return await sesiHabisDariRespons(res);
      } catch {
        return false; // probe juga gagal → benar-benar luring / server mati
      } finally {
        setTimeout(() => {
          probeBerjalan = null;
        }, 0);
      }
    })();
  }
  return probeBerjalan;
}

/** Beri tahu UI (overlay) bahwa sesi habis. Aman dipanggil berulang. */
export function laporSesiHabis(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
}

/** Untuk handler `onerror` EventSource: probe, lalu laporkan bila sesi habis. */
export function periksaSesiSetelahPutus(fetchImpl: typeof fetch = fetch): void {
  void sesiHabisSetelahGagalJaringan(fetchImpl).then((habis) => {
    if (habis) laporSesiHabis();
  });
}

/** Galat fetch karena dibatalkan (bukan jaringan). */
export const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
