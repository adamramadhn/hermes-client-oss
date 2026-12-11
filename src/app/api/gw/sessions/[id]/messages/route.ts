import { NextRequest, NextResponse } from "next/server";

import { fetchGatewayMessages } from "@/lib/gateway/server";

/**
 * GET /api/gw/sessions/[id]/messages — transcript tail proxy.
 * `order=latest` responses are only read as a tail when the pagination echo
 * confirms it (desktop parity); we surface `pagination` so the caller can check.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await fetchGatewayMessages(id);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { ok: true, ...result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export const dynamic = "force-dynamic";
