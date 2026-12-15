import { handleAturAmbang, handleKuota } from "@/lib/seneschal/handler";

/** GET /api/seneschal/kuota — kuota mingguan daemon (op v4 `kuota`). Daemon lama → 501 `VERSI_TIDAK_DIDUKUNG`. */
export function GET(req: Request) {
  return handleKuota(req, { log: (m) => console.warn(m) });
}

/** POST /api/seneschal/kuota — `{ambang: 1..100}` → op v4 `atur_ambang` (kendali). Same-origin wajib (R6). */
export function POST(req: Request) {
  return handleAturAmbang(req, { log: (m) => console.warn(m) });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
