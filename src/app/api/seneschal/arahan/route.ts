import { handleArahan, handleArahanDaftar } from "@/lib/seneschal/handler";

/** GET /api/seneschal/arahan — ≤ 50 arahan terbaru (op v3 `arahan_daftar`, tanpa teks). */
export function GET(req: Request) {
  return handleArahanDaftar(req, { log: (m) => console.warn(m) });
}

/** POST /api/seneschal/arahan — `{teks, kunci}` → permintaan perencanaan `P-n` (op v3 `arahan`). Same-origin wajib (R6). */
export function POST(req: Request) {
  return handleArahan(req, { log: (m) => console.warn(m) });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
