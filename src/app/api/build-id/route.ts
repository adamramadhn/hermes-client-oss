import { NextResponse } from "next/server";

import { getBuildId } from "@/lib/build/build-id";

/**
 * GET /api/build-id — `{ buildId }` of the running server build. The client
 * compares it with the id it saw at load to offer/perform a reload after a
 * deploy (a PWA resumed from memory keeps running the old bundle otherwise).
 */
export function GET() {
  return NextResponse.json(
    { buildId: getBuildId() },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
