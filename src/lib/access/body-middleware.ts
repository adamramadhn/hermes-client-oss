/**
 * KHUSUS SERVER. Menunggu body permintaan habis di middleware SEBELUM handler rute berjalan.
 *
 * Catatan: Next 16.x meng-`await` finalize() sehingga balapan di bawah tidak lagi terjadi dan upload
 * tidak lagi bergantung pada pengurasan ini. Di Next 16 pengurasan hanya berguna untuk pemeriksaan
 * 413/400 (body > batas tee terpotong diam-diam; Content-Length tidak cocok). Dijaga oleh tes
 * integrasi lewat prosesMiddleware (JWT valid + body di atas batas).
 * EFEK SAMPING Next 16: karena finalize() di-await, SETIAP permintaan ber-body (juga yang ditolak
 * guard: 401/403/503/413) baru dijawab setelah klien selesai mengirim seluruh body (terukur: 401
 * setelah 1 MB penuh; di Next 15 sudah setelah ±128 KiB). Penolakan dini di sini tidak lagi menghemat
 * bandwidth/waktu. Pertahanan sebenarnya ada di nginx (request buffering + client_max_body_size) di
 * depan aplikasi; yang terpapar hanya loopback :3900 (user lokal host).
 *
 * Masalah (Next 15.5.29, middleware runtime Node.js, produksi): untuk setiap permintaan ber-body,
 * `next-server.js` men-tee body asli (`getCloneableBody().cloneBodyStream()`, server/body-streams.js):
 * listener `data` dipasang pada IncomingMessage, salinan A diberikan ke middleware, salinan B
 * disimpan. Setelah middleware selesai, Next memanggil `requestData.body.finalize()` TANPA `await`.
 * `finalize` menunggu event `end` body asli, lalu baru mengganti IncomingMessage dengan salinan B.
 * Bila body belum selesai diunggah saat middleware kembali, handler rute membuat `NextRequest`
 * dari IncomingMessage yang sudah "dibaca" listener tee → undici melempar
 * `TypeError: Response body object should not be disturbed or locked` di luar handler → 500 HTML.
 * Ini soal WAKTU, bukan ukuran: loopback gagal mulai ±512 KB, jaringan HP lambat bahkan 50 KB.
 *
 * Perbaikan: setelah guard lolos, middleware membaca salinan A sampai habis. Salinan A berakhir
 * hanya setelah body asli `end`, jadi saat middleware kembali janji `end` sudah selesai dan
 * kelanjutan `finalize` (antre lebih dulu) mengganti body sebelum handler membacanya.
 * Biaya: body sudah disalin penuh oleh Next (salinan B); salinan A hanya dibaca lalu dibuang.
 * Permintaan yang ditolak guard TIDAK dibaca body-nya oleh kode ini (di Next 15 penolakan seketika;
 * di Next 16 tetap menunggu body habis, lihat catatan di atas).
 *
 * Di atas batas tee (`proxyClientMaxBodySize`) Next memotong kedua salinan dan salinan A
 * berakhir SEBELUM body asli: perlombaan yang sama kembali. Karena itu body di atas batas ditolak
 * 413 di sini: lewat Content-Length sebelum membaca, atau (tanpa Content-Length) bila salinan A
 * mendekati batas.
 */

/** Batas tee body Next untuk middleware (next.config.ts `proxyClientMaxBodySize`). */
export const BATAS_BODY_MIDDLEWARE_MB = 32;
export const BATAS_BODY_MIDDLEWARE = BATAS_BODY_MIDDLEWARE_MB * 1024 * 1024;
/** Tanpa Content-Length, salinan yang terpotong berhenti ≤ batas; 1 MiB > potongan chunk mana pun. */
const MARGIN_TANPA_PANJANG = 1024 * 1024;

const NO_STORE = { "cache-control": "no-store" } as const;

function tolakBody(pathname: string, status: 400 | 413, pesan: string): Response {
  const p = pathname.toLowerCase();
  if (p === "/api" || p.startsWith("/api/")) {
    return Response.json({ ok: false, reason: pesan, error: { kind: "body", pesan } }, { status, headers: NO_STORE });
  }
  return new Response(`${pesan}\n`, { status, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
}

/**
 * Baca body `request` sampai habis (dibuang). null = selesai, lanjutkan ke handler;
 * Response = tolak (413 terlalu besar, 400 body terputus).
 */
export async function habiskanBody(
  request: Request,
  pathname: string,
  batas: number = BATAS_BODY_MIDDLEWARE
): Promise<Response | null> {
  if (request.method === "GET" || request.method === "HEAD" || !request.body) return null;
  const terlaluBesar = `body terlalu besar (maks ${Math.floor(batas / (1024 * 1024))} MB)`;
  const cl = request.headers.get("content-length");
  const panjang = cl !== null && /^\d+$/.test(cl.trim()) ? Number(cl.trim()) : null;
  if (panjang !== null && panjang > batas) return tolakBody(pathname, 413, terlaluBesar);

  let dibaca = 0;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      dibaca += value.byteLength;
    }
  } catch {
    return tolakBody(pathname, 400, "body permintaan terputus");
  } finally {
    reader.releaseLock();
  }
  if (panjang === null && dibaca > batas - MARGIN_TANPA_PANJANG) return tolakBody(pathname, 413, terlaluBesar);
  if (panjang !== null && dibaca !== panjang) return tolakBody(pathname, 400, "body permintaan terputus");
  return null;
}
