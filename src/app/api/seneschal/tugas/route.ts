import { handleTugas } from "@/lib/seneschal/handler";

/** GET /api/seneschal/tugas — daftar task/PR yang ditangani daemon (op `tugas`, ≤ 200). */
export function GET(req: Request) {
  return handleTugas(req, { log: (m) => console.warn(m) });
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
