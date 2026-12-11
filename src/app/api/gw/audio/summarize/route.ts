import { NextRequest, NextResponse } from "next/server";

import { sanitizeSummary } from "@/lib/voice/spoken-text";

/**
 * POST /api/gw/audio/summarize { text } → { ok: true, summary } | { ok: false, reason }
 *
 * One small LLM call (OpenAI-compatible chat completions via any compatible LLM gateway) that
 * turns a long reply's prose into a ≤2-sentence Indonesian summary for TTS.
 * Server-side only: the key never reaches the browser.
 *
 * Env (.env.local):
 *   LLM_SUMMARY_BASE_URL  e.g. https://llm.contoh.id/v1 (no built-in default: unset → feature off, 503)
 *   LLM_SUMMARY_API_KEY
 *   LLM_SUMMARY_MODEL     default "assist-model" (alias on the gateway; pick a fast model)
 *   LLM_SUMMARY_TIMEOUT_MS default 8000
 * The default model is a reasoning model: `reasoning_effort: "none"` keeps
 * it at ~2.5 s; without it the token budget goes to hidden reasoning.
 * Any failure returns ok:false fast; the client then speaks the first
 * paragraph instead (speech never waits on this route).
 */
export const runtime = "nodejs";

const MAX_INPUT = 8000;
const SYSTEM_PROMPT =
  "Ringkas balasan berikut untuk DIBACAKAN dengan suara. Maksimal 2 kalimat, bahasa Indonesia percakapan yang natural, tanpa markdown/kode/link/nama file. Sampaikan intinya seolah menceritakan ke teman.";

function config() {
  const base = (process.env.LLM_SUMMARY_BASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.LLM_SUMMARY_API_KEY || "").trim();
  const model = (process.env.LLM_SUMMARY_MODEL || "assist-model").trim();
  const timeoutMs = Number(process.env.LLM_SUMMARY_TIMEOUT_MS) || 8000;
  return { base, key, model, timeoutMs };
}

export async function POST(request: NextRequest) {
  const { base, key, model, timeoutMs } = config();
  if (!base || !key) return NextResponse.json({ ok: false, reason: "unconfigured" }, { status: 503 });

  let text = "";
  try {
    const body = (await request.json()) as { text?: unknown };
    text = typeof body.text === "string" ? body.text.trim() : "";
  } catch {
    return NextResponse.json({ ok: false, reason: "expected JSON" }, { status: 400 });
  }
  if (!text) return NextResponse.json({ ok: false, reason: "empty" }, { status: 400 });

  const started = Date.now();
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 600,
        stream: false,
        reasoning_effort: "none",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: text.slice(0, MAX_INPUT) },
        ],
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.error("[voice] summarize HTTP", response.status, `${Date.now() - started}ms`);
      return NextResponse.json({ ok: false, reason: `upstream ${response.status}` }, { status: 502 });
    }
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = data.choices?.[0]?.message?.content;
    const summary = typeof content === "string" ? sanitizeSummary(content) : "";
    if (!summary) return NextResponse.json({ ok: false, reason: "empty summary" }, { status: 502 });
    return NextResponse.json({ ok: true, summary, ms: Date.now() - started });
  } catch (error) {
    const timeout = error instanceof DOMException && error.name === "TimeoutError";
    console.error("[voice] summarize", timeout ? "timeout" : "error", `${Date.now() - started}ms`);
    return NextResponse.json({ ok: false, reason: timeout ? "timeout" : "error" }, { status: 504 });
  }
}
