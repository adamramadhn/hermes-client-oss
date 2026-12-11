import { NextResponse } from "next/server";

import { gatewayConfig } from "@/lib/gateway/server";
import { getSpeakStreamRelay } from "@/lib/voice/speak-stream-relay";

/**
 * Streaming spoken replies (Tier 2). Opens a gateway `speak-stream` socket for
 * one reply server-side — the browser never dials the gateway itself.
 *
 * POST → { ok: true, id } — feed it via
 *   POST /api/gw/audio/speak-stream/<id>/text | /done | /stop
 * and read PCM through the SSE bridge
 *   GET  /api/gw/stream/speak/<id>   (nginx no-buffering location).
 */
export const runtime = "nodejs";

export async function POST() {
  if (!gatewayConfig().hasToken) {
    return NextResponse.json({ ok: false, reason: "unconfigured" }, { status: 503 });
  }
  const session = getSpeakStreamRelay().open();
  if (!session) {
    return NextResponse.json({ ok: false, reason: "too many speak-stream sessions" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, id: session.id }, { headers: { "Cache-Control": "no-store" } });
}
