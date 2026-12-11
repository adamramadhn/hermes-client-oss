import { NextRequest, NextResponse } from "next/server";

import { readArtifact } from "@/lib/artifact/read";

/**
 * GET /api/artifact?path=/absolute/file — preview artifact dari disk HOST ini
 * dengan hak user service PWA (T5: `hermes-pwa`, bukan root; tanpa gateway).
 * Logika ada di src/lib/artifact/read.ts: berkas dibuka dulu (O_NOFOLLOW),
 * lalu path NYATA berkas yang terbuka (/proc/self/fd) dicek ulang dengan
 * src/lib/artifact/realpath-guard.ts + denylist classify.ts, dan isinya dibaca
 * dari handle yang sama (tanpa celah cek-lalu-baca).
 *
 * Response sukses: { ok:true, path, name, dir, size, mtimeMs, kind, mime,
 * content? (text|html), dataUrl? (image) }. Error: { ok:false, reason }
 * Bahasa Indonesia + status pas (400/403/404/413/415).
 */

export async function GET(request: NextRequest) {
  const r = await readArtifact(request.nextUrl.searchParams.get("path") ?? "");
  return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
