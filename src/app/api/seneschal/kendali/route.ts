import { handleKendali } from "@/lib/seneschal/handler";

/**
 * POST /api/seneschal/kendali — `{aksi: "jeda"|"lanjut"|"reset_harian"}` atau
 * `{aksi: "henti_paksa", slot, konfirmasi: "henti"}`. Same-origin wajib (R6).
 */
export function POST(req: Request) {
  return handleKendali(req, { log: (m) => console.warn(m) });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
