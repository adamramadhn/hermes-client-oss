import { NextRequest, NextResponse } from "next/server";

import { safeGatewayReason } from "@/lib/gateway/safe-reason";
import { getGatewayManager } from "@/lib/gateway/server";

/**
 * POST /api/gw/attach — stage image bytes on the gateway (WS RPC
 * `image.attach_bytes`, gateway/session_images.py). multipart/form-data:
 *   session_id: string, file: File (png/jpeg/gif/webp, ≤ 25 MB)
 * → { ok, path, mime, name } — pass {path, mime} as a `prompt.submit` attachment.
 */
const MAX_BYTES = 25 * 1024 * 1024;
const MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, reason: "expected multipart form" }, { status: 400 });
  }
  const sessionId = String(form.get("session_id") ?? "").trim();
  const file = form.get("file");
  if (!sessionId || !(file instanceof File)) {
    return NextResponse.json({ ok: false, reason: "session_id and file are required" }, { status: 400 });
  }
  if (file.size === 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, reason: "file too large (max 25 MB)" }, { status: 413 });
  }
  if (file.type && !MIMES.has(file.type)) {
    return NextResponse.json({ ok: false, reason: "only PNG, JPEG, GIF or WebP images" }, { status: 415 });
  }

  const manager = getGatewayManager();
  manager.ensureConnected();
  try {
    // attach_bytes refuses a connection that has not subscribed to the session.
    await manager.resumeSession(sessionId);
    const bytes = Buffer.from(await file.arrayBuffer());
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const result = (await manager.rpc(
      "image.attach_bytes",
      {
        session_id: sessionId,
        content_base64: bytes.toString("base64"),
        filename: file.name || "upload",
        ...(ext ? { ext } : {}),
      },
      60_000
    )) as { path?: string; mime?: string; name?: string } | null;
    if (!result?.path || !result.mime) {
      return NextResponse.json({ ok: false, reason: "gateway did not stage the file" }, { status: 502 });
    }
    return NextResponse.json({ ok: true, path: result.path, mime: result.mime, name: result.name ?? file.name });
  } catch (error) {
    const kind = (error as { gwStatus?: string }).gwStatus ?? "error";
    const data = (error as { gwData?: { reason?: unknown } }).gwData;
    return NextResponse.json(
      { ok: false, reason: kind === "timeout" ? "timeout" : safeGatewayReason(data?.reason) },
      { status: 502 }
    );
  }
}

export const dynamic = "force-dynamic";
