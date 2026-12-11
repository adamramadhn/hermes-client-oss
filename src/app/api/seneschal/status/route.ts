import { handleStatus } from "@/lib/seneschal/handler";

/** GET /api/seneschal/status — StatusPwa daemon Seneschal (op `status`). Lihat lib/seneschal/handler.ts. */
export function GET(req: Request) {
  return handleStatus(req, { log: (m) => console.warn(m) });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
