import { NextRequest, NextResponse } from "next/server";

import { searchGatewaySessions } from "@/lib/gateway/server";
import { toSearchHits } from "@/lib/search";

/** GET /api/gw/search?q= — message-content search, one hit per session. */
export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 200);
  const headers = { "Cache-Control": "no-store" };
  if (q.length < 2) return NextResponse.json({ ok: true, hits: [] }, { headers });
  const result = await searchGatewaySessions(q);
  if (!result.ok) return NextResponse.json({ ok: false, reason: result.reason }, { headers });
  return NextResponse.json({ ok: true, hits: toSearchHits(result.data.results ?? []) }, { headers });
}

export const dynamic = "force-dynamic";
