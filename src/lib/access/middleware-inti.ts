import { NextResponse, type NextRequest } from "next/server";

import { habiskanBody } from "@/lib/access/body-middleware";
import { guardRequest, type GuardDeps } from "@/lib/access/guard";

/**
 * Isi `src/middleware.ts`, dipisah agar bisa diuji dengan dependensi guard (JWKS uji):
 * 1. guard (default-deny MG) — tolak SEBELUM body dibaca oleh kode ini (Next 16 tetap menunggu body
 *    habis sebelum jawaban terkirim: finalize() di-await; lihat body-middleware.ts);
 * 2. habiskan body (body-middleware.ts) agar handler rute tidak menerima body yang
 *    masih di-tee Next (500 "Response body object should not be disturbed or locked").
 */
export async function prosesMiddleware(request: NextRequest, deps: GuardDeps = {}): Promise<Response> {
  const pathname = request.nextUrl.pathname;
  const result = await guardRequest(pathname, request.headers, deps);
  if (!result.ok) return result.response;
  const tolak = await habiskanBody(request, pathname);
  if (tolak) return tolak;
  return NextResponse.next();
}
