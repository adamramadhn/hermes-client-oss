import type { NextRequest } from "next/server";

import { prosesMiddleware } from "@/lib/access/middleware-inti";

/**
 * Autentikasi aplikasi untuk SEMUA path (milestone MG; docs/auth-rute.md).
 * Default-deny: selain pengecualian eksplisit di src/lib/access/policy.ts,
 * setiap permintaan wajib JWT Cloudflare Access + email di LEDGER_OWNER_EMAILS,
 * termasuk yang datang langsung ke 127.0.0.1:3900 dari user lokal host.
 *
 * Tanpa `matcher`: middleware berjalan untuk setiap path, jadi rute baru
 * otomatis terlindungi. Runtime Node.js (stabil sejak Next 15.5; dipakai juga di 16.x) agar env dibaca
 * saat runtime dan cache JWKS jose bertahan di proses server.
 *
 * Body permintaan dihabiskan di middleware setelah guard lolos (lihat
 * src/lib/access/body-middleware.ts): tanpa itu upload yang belum selesai saat
 * middleware kembali gagal 500 di Next 15.5 (`/api/gw/attach`, transcribe); Next 16 sudah
 * meng-await finalize() (efeknya: penolakan guard menunggu body habis, ditahan nginx).
 */
export async function middleware(request: NextRequest) {
  return prosesMiddleware(request);
}

export const config = {
  runtime: "nodejs",
};
