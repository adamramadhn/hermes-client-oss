import { NextRequest, NextResponse } from "next/server";

import { getSpeakStreamRelay } from "@/lib/voice/speak-stream-relay";

/**
 * {"stop": true} — barge-in. The gateway stops synthesizing immediately; the
 * relay also treats a plain disconnect as barge-in.
 */
export const runtime = "nodejs";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = getSpeakStreamRelay().forward(id, { stop: true });
  if (result === "ok") return NextResponse.json({ ok: true });
  // A stop aimed at an already-finished session still did its job.
  return NextResponse.json({ ok: true, alreadyClosed: true });
}
