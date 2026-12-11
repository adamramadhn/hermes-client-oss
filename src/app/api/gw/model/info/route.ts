import { NextResponse } from "next/server";

import { fetchModelInfo } from "@/lib/gateway/server";

/** GET /api/gw/model/info — resolved metadata for the configured model. */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const result = await fetchModelInfo();
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: result.status === 0 ? 502 : result.status, headers }
    );
  }
  return NextResponse.json({ ok: true, info: result.data }, { headers });
}

export const dynamic = "force-dynamic";
