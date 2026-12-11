/**
 * Parser for user chat message text → flat render segments.
 *
 * Deliberately NOT a full markdown renderer (headings/bold/lists stay plain
 * text — user bubbles must stay compact). Priority order:
 *
 * 1. Fenced code blocks (``` ```), opening fence must sit at line start.
 *    URL auto-linking never applies inside a fence. An unclosed fence is
 *    rendered as literal text instead of swallowing the whole message.
 * 2. Inline `code` spans (single backticks, same line).
 * 3. http/https URL auto-link on the remaining plain text, with trailing
 *    sentence punctuation and unbalanced closing brackets left outside the
 *    link.
 *
 * Pure function — output is consumed by UserTurn to build React nodes
 * (no dangerouslySetInnerHTML anywhere).
 */

export type UserMessageSegment =
  | { kind: "code"; code: string; lang?: string }
  | { kind: "text"; text: string }
  | { kind: "inline-code"; code: string }
  | { kind: "link"; text: string; url: string };

const FENCE = "```";

const INLINE_CODE_RE = /`([^`\n]+)`/g;
// Anything a URL won't legitimately contain: whitespace, angle/quotes/backtick.
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
// Sentence punctuation that usually terminates the sentence, not the URL.
const TRAILING_PUNCT_RE = /[.,;:!?]$/;

/** Parse a user message into renderable segments. */
export function parseUserMessage(text: string): UserMessageSegment[] {
  const segments: UserMessageSegment[] = [];
  let rest = text;

  while (rest.length > 0) {
    const open = findFenceOpen(rest);
    if (open === -1) {
      pushTextWithInlineCode(segments, rest);
      break;
    }
    if (open > 0) {
      pushTextWithInlineCode(segments, rest.slice(0, open));
    }

    // Info line: everything after ``` up to the end of that line.
    const lineEnd = rest.indexOf("\n", open);
    const infoLine =
      lineEnd === -1 ? rest.slice(open + FENCE.length) : rest.slice(open + FENCE.length, lineEnd);
    const lang = firstToken(infoLine.trim());
    const contentStart = lineEnd === -1 ? rest.length : lineEnd + 1;

    const close = rest.indexOf(FENCE, contentStart);
    if (close === -1) {
      // Unclosed fence: emit the marker as literal text and keep parsing the
      // remainder as normal (linkified) text.
      pushTextWithInlineCode(segments, rest.slice(open));
      break;
    }

    const code = rest.slice(contentStart, close).replace(/\r?\n$/, "");
    segments.push({ kind: "code", code, lang });

    rest = rest.slice(close + FENCE.length);
    if (rest.startsWith("\r\n")) rest = rest.slice(2);
    else if (rest.startsWith("\n")) rest = rest.slice(1);
  }

  return mergeAdjacentText(segments);
}

/** Merge adjacent plain-text segments (fence fallbacks can split them). */
function mergeAdjacentText(segments: UserMessageSegment[]): UserMessageSegment[] {
  const merged: UserMessageSegment[] = [];
  for (const segment of segments) {
    const prev = merged[merged.length - 1];
    if (segment.kind === "text" && prev?.kind === "text") {
      prev.text += segment.text;
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

/** Index of a ``` that opens a code fence: line start, allowing indentation. */
function findFenceOpen(text: string): number {
  let from = 0;
  for (;;) {
    const at = text.indexOf(FENCE, from);
    if (at === -1) return -1;
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    if (/^[ \t]*$/.test(text.slice(lineStart, at))) return at;
    from = at + 1;
  }
}

/** First word of a fence info line, or undefined when empty. */
function firstToken(info: string): string | undefined {
  const token = info.split(/\s+/)[0];
  return token ? token : undefined;
}

/** Split a text chunk on inline code spans, then linkify the plain parts. */
function pushTextWithInlineCode(out: UserMessageSegment[], text: string): void {
  if (!text) return;
  let last = 0;
  for (const match of text.matchAll(INLINE_CODE_RE)) {
    linkifyInto(out, text.slice(last, match.index));
    out.push({ kind: "inline-code", code: match[1] });
    last = match.index + match[0].length;
  }
  linkifyInto(out, text.slice(last));
}

/** Auto-link http/https URLs inside a plain-text chunk. */
function linkifyInto(out: UserMessageSegment[], text: string): void {
  if (!text) return;
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const { url, trail } = splitTrailingPunctuation(match[0]);
    const before = text.slice(last, match.index);
    if (before) out.push({ kind: "text", text: before });
    out.push({ kind: "link", text: url, url });
    if (trail) out.push({ kind: "text", text: trail });
    // Advance past the full match (URL + separated trailing punctuation).
    last = match.index + match[0].length;
  }
  const tail = text.slice(last);
  if (tail) out.push({ kind: "text", text: tail });
}

/**
 * Keep sentence punctuation and unbalanced closing brackets out of the URL:
 * "https://x.dev/a." links to /a, but "…/Foo_(bar)" keeps its parens.
 */
function splitTrailingPunctuation(candidate: string): { url: string; trail: string } {
  let end = candidate.length;
  while (end > 0 && TRAILING_PUNCT_RE.test(candidate[end - 1])) end -= 1;
  for (;;) {
    const ch = candidate[end - 1];
    if (ch !== ")" && ch !== "]" && ch !== "}") break;
    const openCh = ch === ")" ? "(" : ch === "]" ? "[" : "{";
    if (countChar(candidate, end, ch) <= countChar(candidate, end, openCh)) break;
    end -= 1;
  }
  return { url: candidate.slice(0, end), trail: candidate.slice(end) };
}

function countChar(text: string, end: number, ch: string): number {
  let n = 0;
  for (let i = 0; i < end; i++) if (text[i] === ch) n += 1;
  return n;
}
