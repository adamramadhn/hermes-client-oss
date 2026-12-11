import { NextRequest, NextResponse } from "next/server";

import { fetchGatewaySessions } from "@/lib/gateway/server";
import { mutateSession } from "@/lib/gateway/mutate";
import { isDefaultSessionTitle } from "@/lib/session-title";
import { isInternalNoticeText } from "@/lib/gateway/internal-notice";

/**
 * POST /api/gw/sessions/auto-title { session_id, text }
 *   → { ok: true, title, source: "llm" | "fallback" }
 *   → { ok: true, skipped: true, reason }
 *   → { ok: false, reason }
 *
 * Replaces the generated "Sesi baru · …" title with a short summary of the
 * session's first user message (Claude/Discord style). One small LLM call
 * using the SAME LLM gateway config as /api/gw/audio/summarize (no new secrets);
 * a deterministic truncation of the message is the never-fails fallback.
 *
 * Guards: the CURRENT gateway-side title must still match the default pattern
 * (re-checked right before the rename, so a manual rename mid-flight wins),
 * and the rename goes through the same session.mutate path as manual renames.
 */
export const runtime = "nodejs";

const MAX_PROMPT_CHARS = 1200;
const MAX_TITLE_CHARS = 48;
const MAX_TITLE_WORDS = 6;

/* Same env/kredensial as the summarize route — no new secrets. */
function llmConfig() {
  const base = (process.env.LLM_SUMMARY_BASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.LLM_SUMMARY_API_KEY || "").trim();
  const model = (process.env.LLM_SUMMARY_MODEL || "assist-model").trim();
  const timeoutMs = Number(process.env.LLM_SUMMARY_TIMEOUT_MS) || 8000;
  return { base, key, model, timeoutMs };
}

const SYSTEM_PROMPT =
  "Buat judul singkat untuk sesi chat berdasarkan pesan pengguna berikut. " +
  "Aturan: 3 sampai 5 kata, polos dan deskriptif, tanpa tanda kutip, tanpa prefix " +
  "(jangan awali dengan 'Judul:'), tanpa emoji, tanpa markdown, satu baris saja. " +
  "Gunakan bahasa yang sama dengan pesan pengguna.";

/** Markdown, newlines and extra whitespace never belong in a title. */
function cleanText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`~#[\]>|]/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut on a word boundary, then drop dangling punctuation. */
function cutWords(text: string, maxWords: number, maxChars: number): string {
  const words = text.split(" ").slice(0, maxWords).join(" ");
  const cut = words.length > maxChars ? words.slice(0, maxChars).replace(/\s\S*$/, "") : words;
  return cut.replace(/[\s:;,.!?·-]+$/, "").trim();
}

/** Strip LLM decorations: quotes, "Judul:"-style prefixes, stray markdown. */
function sanitizeLlmTitle(raw: string): string {
  const cleaned = cleanText(raw)
    .replace(/^(judul|title)\s*:\s*/i, "")
    .replace(/^["'“”«»]+|["'“”«»]+$/g, "")
    .trim();
  return cutWords(cleaned, 8, MAX_TITLE_CHARS);
}

/** Deterministic fallback — the flow never fails to produce a title. */
function fallbackTitle(raw: string): string {
  return cutWords(cleanText(raw), MAX_TITLE_WORDS, MAX_TITLE_CHARS);
}

async function llmTitle(text: string, timeoutMs: number): Promise<string | null> {
  const { base, key, model } = llmConfig();
  if (!base || !key) return null;
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 40,
        stream: false,
        reasoning_effort: "none",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: text.slice(0, MAX_PROMPT_CHARS) },
        ],
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") return null;
    const title = sanitizeLlmTitle(content);
    // Too short to be a real title → let the fallback speak.
    return title.length >= 3 ? title : null;
  } catch {
    return null; // timeout / network / parse → deterministic fallback
  }
}

export async function POST(request: NextRequest) {
  let sessionId = "";
  let text = "";
  try {
    const body = (await request.json()) as { session_id?: unknown; text?: unknown };
    sessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
    text = typeof body.text === "string" ? body.text.trim() : "";
  } catch {
    return NextResponse.json({ ok: false, reason: "expected JSON" }, { status: 400 });
  }
  if (!sessionId || !text) {
    return NextResponse.json({ ok: false, reason: "session_id dan text wajib" }, { status: 400 });
  }
  // A gateway notification (background process done, subagent result) is not
  // the user's first message — never title a session after machinery.
  if (isInternalNoticeText(text)) {
    return NextResponse.json({ ok: true, skipped: true, reason: "internal notification" });
  }

  // Guard: only sessions still carrying the generated default title. The
  // just-created session is the most recent row, so the small list has it.
  const sessions = await fetchGatewaySessions(60);
  const row = sessions.ok
    ? (sessions.data.sessions ?? []).find((candidate) => candidate.id === sessionId)
    : null;
  if (!sessions.ok) {
    return NextResponse.json({ ok: false, reason: sessions.reason }, { status: 502 });
  }
  if (!row) {
    return NextResponse.json({ ok: true, skipped: true, reason: "session not in recent list" });
  }
  if (!isDefaultSessionTitle(row.title)) {
    return NextResponse.json({ ok: true, skipped: true, reason: "renamed or custom title" });
  }

  const generated = await llmTitle(text, llmConfig().timeoutMs);
  const title = generated ?? fallbackTitle(text);
  if (!title) {
    // Only possible when the message is decoration-only; leave the default.
    return NextResponse.json({ ok: true, skipped: true, reason: "empty title" });
  }

  // Re-check AFTER the (possibly slow) LLM call: a manual rename during those
  // seconds must win over the auto title.
  const fresh = await fetchGatewaySessions(60);
  const freshRow = fresh.ok
    ? (fresh.data.sessions ?? []).find((candidate) => candidate.id === sessionId)
    : null;
  if (!freshRow || !isDefaultSessionTitle(freshRow.title)) {
    return NextResponse.json({ ok: true, skipped: true, reason: "renamed during generation" });
  }

  const result = await mutateSession(sessionId, "rename", { title });
  if (!result.ok) {
    return NextResponse.json({ ok: false, reason: result.reason }, { status: result.status });
  }
  return NextResponse.json({ ok: true, title, source: generated ? "llm" : "fallback" });
}

export const dynamic = "force-dynamic";
