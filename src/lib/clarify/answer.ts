/**
 * clarify answer wire format (Hermes `clarify.respond {answer: string}`),
 * mirrored from tools/clarify_tool.py `_clean_answer`:
 *  - single select / typed answer → the plain string;
 *  - multi select → a JSON ARRAY string (`["a","b"]`) — the tool decodes it
 *    into a list; a comma-joined string would arrive as ONE typed answer;
 *  - "" = skip.
 * Choices may carry the "(Recommended)" display suffix; the tool strips it
 * server-side, so the raw choice is sent back unchanged.
 */

const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** "Opsi A (Recommended)" → { label: "Opsi A", recommended: true }. */
export function splitRecommended(choice: string): { label: string; recommended: boolean } {
  const recommended = RECOMMENDED.test(choice);
  return { label: recommended ? choice.replace(RECOMMENDED, "").trim() : choice, recommended };
}

/** Picks → the `answer` string for clarify.respond. */
export function encodeClarifyAnswer(picks: readonly string[], multi: boolean): string {
  const clean = picks.map((p) => p.trim()).filter(Boolean);
  if (!multi) return clean[0] ?? "";
  return clean.length > 0 ? JSON.stringify(clean) : "";
}

/** A sent/settled answer → display items (JSON array unpacked, labels cleaned). */
export function decodeClarifyAnswer(answer: string): string[] {
  const trimmed = answer.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => splitRecommended(x).label);
      }
    } catch {
      /* typed answer that merely starts with "[" */
    }
  }
  return [splitRecommended(trimmed).label];
}
