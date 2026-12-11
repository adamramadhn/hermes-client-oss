import { NextRequest, NextResponse } from "next/server";

import { getSpeakStreamRelay } from "@/lib/voice/speak-stream-relay";

/**
 * Forward one incremental text frame to the session's gateway speak-stream
 * socket. The gateway cuts sentences itself (SentenceChunker) — the client
 * just feeds reply deltas (or, in "rangkuman" style, the whole summary as a
 * single frame).
 */
export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let body: { text?: unknown };
  try {
    body = (await request.json()) as { text?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "expected JSON" }, { status: 400 });
  }
  if (typeof body.text !== "string" || !body.text) {
    return NextResponse.json({ ok: false, reason: "empty" }, { status: 400 });
  }
  const result = getSpeakStreamRelay().forward(id, { text: body.text });
  if (result === "ok") return NextResponse.json({ ok: true });
  return NextResponse.json(
    { ok: false, reason: result === "unknown" ? "unknown session" : "session closed" },
    { status: result === "unknown" ? 404 : 410 }
  );
}
