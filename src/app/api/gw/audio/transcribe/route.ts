import { NextRequest, NextResponse } from "next/server";

import { gatewayConfig, gwPostJson } from "@/lib/gateway/server";

/**
 * POST /api/gw/audio/transcribe — push-to-talk STT. multipart/form-data:
 *   file: audio Blob (webm/opus, mp4/aac, ogg, wav; ≤ 20 MB)
 * Proxies to the gateway's batch STT, `POST /api/audio/transcribe`
 * ({data_url, mime_type} JSON, hermes_cli/web_routers/audio.py). The browser
 * never talks to the gateway directly.
 * → { ok: true, transcript, provider } | { ok: false, reason }
 *
 * Language: the gateway route has NO per-request language field; it uses the
 * host's `stt.language` (currently `en`). See docs/voice-immersive.md.
 */
export const runtime = "nodejs";

const MAX_BYTES = 20 * 1024 * 1024; // gateway cap is 25 MB decoded
const ALLOWED = /^(audio\/[a-z0-9.+-]+|video\/webm)$/i;

export async function POST(request: NextRequest) {
  if (!gatewayConfig().hasToken) {
    return NextResponse.json({ ok: false, reason: "unconfigured" }, { status: 503 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, reason: "expected multipart form" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ ok: false, reason: "empty" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, reason: "too_large" }, { status: 413 });
  }
  const mime = (file.type || "audio/webm").split(";", 1)[0].trim().toLowerCase();
  if (!ALLOWED.test(mime)) {
    return NextResponse.json({ ok: false, reason: "unsupported_format" }, { status: 415 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const result = await gwPostJson<{ ok?: boolean; transcript?: string; provider?: string }>(
    "/api/audio/transcribe",
    { data_url: `data:${mime};base64,${bytes.toString("base64")}`, mime_type: mime },
    90_000
  );
  if (!result.ok) {
    const detail = result.detail ?? "";
    const reason =
      result.reason === "timeout"
        ? "timeout"
        : /no stt provider/i.test(detail)
          ? "stt_unavailable"
          : result.status === 0
            ? "gateway_unreachable"
            : "failed";
    if (reason !== "timeout") console.error("[gw] transcribe failed:", result.status, detail.slice(0, 200));
    return NextResponse.json({ ok: false, reason }, { status: reason === "stt_unavailable" ? 503 : 502 });
  }
  return NextResponse.json({
    ok: true,
    transcript: String(result.data?.transcript ?? "").trim(),
    provider: result.data?.provider ?? null,
  });
}
