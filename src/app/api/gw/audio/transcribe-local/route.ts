import { NextRequest, NextResponse } from "next/server";

/**
 * POST /api/gw/audio/transcribe-local — PRIVATE push-to-talk STT. multipart/
 * form-data: file: audio Blob (webm/opus, mp4/aac, ogg, wav; ≤ 20 MB) and
 * ?model=small|turbo (default small).
 *
 * Proxies to the local faster-whisper microservice (whisper-local systemd
 * unit, 127.0.0.1:3917 — loopback only): the audio is base64-wrapped into the
 * same {data_url, mime_type} JSON the gateway route builds and POSTed to
 * /transcribe?model=<model>. Audio never leaves this VPS; latency is honest
 * and slow (small ≈ 22 s, turbo ≈ 36-50 s per utterance on a small CPU-only host),
 * so clients keep the request open for up to 3 minutes.
 * → { ok: true, transcript, provider: "local", model } | { ok: false, reason }
 */
export const runtime = "nodejs";

const MAX_BYTES = 20 * 1024 * 1024;
const ALLOWED = /^(audio\/[a-z0-9.+-]+|video\/webm)$/i;
const MODELS = new Set(["small", "turbo"]);
const TIMEOUT_MS = 180_000;

function localSttConfig() {
  const base = (process.env.WHISPER_LOCAL_URL || "http://127.0.0.1:3917").trim().replace(/\/+$/, "");
  const token = (process.env.LOCAL_AUTH_TOKEN || "").trim();
  return { base, token };
}

export async function POST(request: NextRequest) {
  const { base, token } = localSttConfig();
  const requested = request.nextUrl.searchParams.get("model") ?? "";
  const model = MODELS.has(requested) ? requested : "small";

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
  try {
    const response = await fetch(`${base}/transcribe?model=${model}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-Local-Auth": token } : {}),
      },
      body: JSON.stringify({
        data_url: `data:${mime};base64,${bytes.toString("base64")}`,
        mime_type: mime,
        language: "id",
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 200);
      console.error(`[stt-local] transcribe failed: HTTP ${response.status} ${detail}`);
      return NextResponse.json(
        { ok: false, reason: response.status === 404 ? "stt_local_unavailable" : "failed" },
        { status: response.status === 404 ? 503 : 502 }
      );
    }
    const data = (await response.json()) as {
      ok?: boolean;
      transcript?: string;
      model?: string;
      language?: string;
      error?: string;
    };
    if (!data.ok) {
      console.error(`[stt-local] transcribe refused: ${String(data.error ?? "unknown").slice(0, 200)}`);
      return NextResponse.json({ ok: false, reason: "failed" }, { status: 502 });
    }
    return NextResponse.json({
      ok: true,
      transcript: String(data.transcript ?? "").trim(),
      provider: "local",
      model: data.model === "turbo" ? "turbo" : model,
    });
  } catch (error) {
    const timeout = error instanceof DOMException && error.name === "TimeoutError";
    const reason = timeout ? "timeout" : "stt_local_unavailable";
    console.error(`[stt-local] unreachable (${reason}):`, error instanceof Error ? error.message : error);
    return NextResponse.json({ ok: false, reason }, { status: reason === "timeout" ? 504 : 502 });
  }
}

export const dynamic = "force-dynamic";
