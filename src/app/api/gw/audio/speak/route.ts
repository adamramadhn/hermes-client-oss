import { NextRequest, NextResponse } from "next/server";

import { gatewayConfig, gwPostJson } from "@/lib/gateway/server";

/**
 * Spoken replies (Tier 2), proxied to the gateway's non-streaming TTS.
 *
 * GET  → { ok, gatewayLang } — language of the HOST's TTS voice as declared by
 *        `VOICE_GATEWAY_TTS_LANG` in .env.local. The gateway route takes only
 *        `{text}` (no per-request voice), so the client uses gateway audio only
 *        when this says the configured voice is Indonesian ("id").
 * POST { text } → audio bytes (audio/mpeg | ogg | wav) from
 *        `POST /api/audio/speak` (hermes_cli/web_routers/audio.py).
 * POST { warm: boolean } → `POST /api/audio/tts-lease` (pre-load / release the
 *        TTS engine; the first synthesis on a cold host took ~21 s).
 */
export const runtime = "nodejs";

const MAX_TEXT = 4000;
const LEASE = "pwa:read-aloud";

export function GET() {
  return NextResponse.json({
    ok: true,
    gatewayLang: (process.env.VOICE_GATEWAY_TTS_LANG || "").trim().toLowerCase() || null,
  });
}

export async function POST(request: NextRequest) {
  if (!gatewayConfig().hasToken) {
    return NextResponse.json({ ok: false, reason: "unconfigured" }, { status: 503 });
  }
  let body: { text?: unknown; warm?: unknown };
  try {
    body = (await request.json()) as { text?: unknown; warm?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "expected JSON" }, { status: 400 });
  }

  if (typeof body.warm === "boolean") {
    const lease = await gwPostJson("/api/audio/tts-lease", { lease: LEASE, active: body.warm }, 30_000);
    return NextResponse.json({ ok: lease.ok }, { status: lease.ok ? 200 : 502 });
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ ok: false, reason: "empty" }, { status: 400 });
  if (text.length > MAX_TEXT) return NextResponse.json({ ok: false, reason: "too_long" }, { status: 413 });

  const result = await gwPostJson<{ data_url?: string; mime_type?: string }>("/api/audio/speak", { text }, 60_000);
  if (!result.ok) {
    if (result.reason !== "timeout") console.error("[gw] speak failed:", result.status, (result.detail ?? "").slice(0, 200));
    return NextResponse.json({ ok: false, reason: result.reason === "timeout" ? "timeout" : "failed" }, { status: 502 });
  }
  const dataUrl = result.data?.data_url ?? "";
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:") || comma < 0) {
    return NextResponse.json({ ok: false, reason: "no audio" }, { status: 502 });
  }
  const mime = result.data?.mime_type || dataUrl.slice(5, dataUrl.indexOf(";")) || "audio/mpeg";
  const audio = Buffer.from(dataUrl.slice(comma + 1), "base64");
  return new NextResponse(audio, {
    status: 200,
    headers: { "Content-Type": mime, "Cache-Control": "no-store", "Content-Length": String(audio.length) },
  });
}
