/** Shared shapes + pure helpers for message-content search. */
import { isInternalNoticeText, isSteerText } from "@/lib/gateway/internal-notice";

export interface SearchHit {
  sessionId: string;
  title: string;
  role: string;
  snippet: string;
  lastActive?: number;
}

export type SnippetPart = { text: string; hit: boolean };

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Compact whitespace and JSON-escape noise from tool output. */
function tidy(text: string): string {
  return text
    .replace(/\\n/g, " ")
    .replace(/\\"/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * FTS rows carry no display_kind: a role=user hit whose snippet opens like a
 * gateway notification is relabelled `notice` so it never passes for the user's
 * words (and loses the user/assistant rank preference). A steer stays `user`.
 */
function hitRole(row: Record<string, unknown>): string {
  const role = str(row.role);
  if (role !== "user") return role;
  const plain = str(row.snippet).replace(/>>>|<<</g, "");
  if (str(row.display_kind) === "steer" || isSteerText(plain)) return role;
  if (
    ["internal_notification", "process_complete", "async_delegation_complete"].includes(str(row.display_kind)) ||
    isInternalNoticeText(plain)
  )
    return "notice";
  return role;
}

/** Gateway rows → one hit per session (first = best rank), user/assistant hits preferred. */
export function toSearchHits(rows: Record<string, unknown>[], max = 8): SearchHit[] {
  const best = new Map<string, SearchHit>();
  // `notice` (internal gateway notification stored as role=user) ranks with tools.
  const rank = (role: string) => (role === "user" || role === "assistant" ? 0 : 1);
  for (const row of rows) {
    const sessionId = str(row.session_id) || str(row.id);
    if (!sessionId) continue;
    const hit: SearchHit = {
      sessionId,
      title: str(row.title) || "Untitled session",
      role: hitRole(row),
      snippet: tidy(str(row.snippet)),
      lastActive: typeof row.last_active === "number" ? row.last_active : undefined,
    };
    const prev = best.get(sessionId);
    if (!prev || rank(hit.role) < rank(prev.role)) best.set(sessionId, hit);
  }
  return [...best.values()].slice(0, max);
}

/** Split `a >>>b<<< c` into highlighted parts. */
export function splitSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const re = />>>(.*?)<<</g;
  let last = 0;
  for (let m = re.exec(snippet); m; m = re.exec(snippet)) {
    if (m.index > last) parts.push({ text: snippet.slice(last, m.index), hit: false });
    if (m[1]) parts.push({ text: m[1], hit: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false });
  return parts;
}
