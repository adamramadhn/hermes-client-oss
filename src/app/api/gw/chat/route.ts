import { NextRequest, NextResponse } from "next/server";

import { safeGatewayReason } from "@/lib/gateway/safe-reason";
import { getGatewayManager } from "@/lib/gateway/server";

/**
 * POST /api/gw/chat — send a chat turn: JSON-RPC `prompt.submit` over the
 * manager's WebSocket. Streaming deltas arrive as `event` notifications on
 * /api/gw/stream, NOT in this response.
 * Body: { session_id: string, text: string, attachments?: [{path, mime}] }
 * (attachments are staged first via /api/gw/attach).
 */
type Attachment = { path: string; mime: string };

function parseAttachments(raw: unknown): Attachment[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 10) return null;
  const out: Attachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const { path, mime } = item as Record<string, unknown>;
    if (typeof path !== "string" || typeof mime !== "string") return null;
    out.push({ path, mime });
  }
  return out;
}
export async function POST(request: NextRequest) {
  let body: { session_id?: string; text?: string; attachments?: unknown };
  try {
    body = (await request.json()) as { session_id?: string; text?: string; attachments?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }

  const sessionId = body.session_id?.trim();
  const text = body.text ?? "";
  const attachments = parseAttachments(body.attachments);
  if (!sessionId || attachments === null || (!text.trim() && attachments.length === 0)) {
    return NextResponse.json({ ok: false, reason: "session_id and text or attachments are required" }, { status: 400 });
  }

  const manager = getGatewayManager();
  manager.ensureConnected();
  try {
    // The gateway refuses prompt.submit from a connection that has not
    // subscribed to the session (session.resume), and requires a client
    // generated submission_id for replay protection.
    await manager.resumeSession(sessionId);
    const result = (await manager.rpc(
      "prompt.submit",
      {
        session_id: sessionId,
        text,
        submission_id: crypto.randomUUID(),
        // Wire shape: [{path, mime}] (gateway/session_ingress_media.py admit_attachments).
        ...(attachments.length > 0 ? { attachments } : {}),
      },
      60_000
    )) as { status?: string } | null;
    return NextResponse.json({ ok: true, status: result?.status ?? null });
  } catch (error) {
    const kind = (error as { gwStatus?: string }).gwStatus ?? "error";
    // A timeout means the ack was slow, not necessarily that the turn failed —
    // report it so the client can inform without double-submitting.
    return NextResponse.json(
      {
        ok: false,
        reason:
          kind === "timeout"
            ? "timeout"
            : safeGatewayReason((error as { gwData?: { reason?: unknown } }).gwData?.reason),
      },
      { status: 502 }
    );
  }
}

export const dynamic = "force-dynamic";
