import { NextRequest, NextResponse } from "next/server";

import { getSpeakStreamRelay } from "@/lib/voice/speak-stream-relay";

/**
 * {"done": true} — the reply text is complete; the gateway flushes its
 * sentence chunker, streams the remaining PCM and sends {"type":"end"}.
 */
export const runtime = "nodejs";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = getSpeakStreamRelay().forward(id, { done: true });
  if (result === "ok") return NextResponse.json({ ok: true });
  return NextResponse.json(
    { ok: false, reason: result === "unknown" ? "unknown session" : "session closed" },
    { status: result === "unknown" ? 404 : 410 }
  );
}
