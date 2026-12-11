/**
 * Spoken-reply style, per device: "rangkuman" (short conversational summary,
 * default) or "penuh" (full cleaned text). localStorage "hermes:voice-style".
 */
import {
  CODE_ONLY_LINE,
  NO_PROSE_LINE,
  SHORT_SPOKEN_LIMIT,
  cleanForSpeech,
  firstParagraph,
  proseOf,
  withSummaryPrefix,
} from "@/lib/voice/spoken-text";

export type VoiceStyle = "rangkuman" | "penuh";
export const VOICE_STYLE_KEY = "hermes:voice-style";
export const VOICE_STYLE_EVENT = "hermes:voice-style-changed";

export function getVoiceStyle(): VoiceStyle {
  try {
    return window.localStorage.getItem(VOICE_STYLE_KEY) === "penuh" ? "penuh" : "rangkuman";
  } catch {
    return "rangkuman";
  }
}

export function setVoiceStyle(style: VoiceStyle) {
  try {
    window.localStorage.setItem(VOICE_STYLE_KEY, style);
  } catch {
    // private mode: the choice lasts for this page only
  }
  window.dispatchEvent(new Event(VOICE_STYLE_EVENT));
}

/** Client-side wait for the summarizer (route itself gives up at 8 s). */
const SUMMARY_WAIT_MS = 9000;

/* Instant-summary heuristic: a first-paragraph candidate in the ±40–400 band
 * that carries no structure remnants (list marker / table pipe / inline code
 * / markdown link) is spoken SEGERA — the LLM summarizer is never started for
 * a fit candidate. (cleanForSpeech already drops code/table/long-list blocks;
 * the remnant guard catches what can still slip through as a paragraph.) */
const INSTANT_MIN_CHARS = 40;
const INSTANT_MAX_CHARS = 400;
const STRUCTURE_REMNANT = /(?:^|\n)\s*(?:[-*+•]|\d+[.)])\s|\||`|\]\(/;

function instantlySpeakable(candidate: string): boolean {
  return (
    candidate.length >= INSTANT_MIN_CHARS &&
    candidate.length <= INSTANT_MAX_CHARS &&
    !STRUCTURE_REMNANT.test(candidate)
  );
}

/**
 * Final assistant markdown → the text to speak.
 * rangkuman: ≤280 chars of prose as-is; longer → LLM summary ("Singkatnya, …"),
 * falling back to the first paragraph on any summarizer failure.
 */
export async function spokenTextFor(
  markdown: string,
  style: VoiceStyle,
  signal: AbortSignal
): Promise<string> {
  const cleaned = cleanForSpeech(markdown);
  const prose = proseOf(cleaned);
  if (!prose) return cleaned.hadCode ? CODE_ONLY_LINE : NO_PROSE_LINE;
  if (style === "penuh" || prose.length <= SHORT_SPOKEN_LIMIT) return prose;

  // Instant heuristic BEFORE the LLM (rangkuman on a long reply): the first
  // prose paragraph in the 40–400 band goes out immediately and the 8 s
  // summarizer is only called when this candidate is unfit. The decision is
  // deliberately final — a fit candidate short-circuits, so audio already
  // playing is never swapped for other text; the LLM path and the
  // first-paragraph fallback below stay exactly as they were.
  const instant = firstParagraph(cleaned);
  if (instantlySpeakable(instant)) return instant;

  const timeout = AbortSignal.timeout(SUMMARY_WAIT_MS);
  const combined =
    typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal;
  try {
    const response = await fetch("/api/gw/audio/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: prose }),
      signal: combined,
    });
    const data = (await response.json()) as { ok: boolean; summary?: string };
    if (data.ok && data.summary?.trim()) return withSummaryPrefix(data.summary.trim());
  } catch (error) {
    if (signal.aborted) throw error; // user barged in: say nothing
  }
  return firstParagraph(cleaned);
}
