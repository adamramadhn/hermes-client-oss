/**
 * Parser marker info sensitif di teks markdown ASSISTANT.
 *
 * Konvensi konten (ditulis oleh agent gateway):
 *  1. Blok multiline : fenced code block dengan bahasa `secret`
 *       ```secret
 *       ISI
 *       ```
 *  2. Nilai pendek inline: `%%nilai%%` (dua persen buka-tutup, satu baris).
 *
 * Fence `secret` TIDAK boleh dirender sebagai code block biasa —
 * `toRenderPieces` memisahkannya sebelum teks masuk ke react-markdown.
 * Prioritas parse: fence dulu, baru inline.
 *
 * NO-FLASH streaming: segmenter yang sama dipakai untuk teks parsial.
 * Begitu marker pembuka (atau awal info string yang masih bisa menjadi
 * `secret`, mis. "```se") terdeteksi tanpa penutup, sisa teks dikembalikan
 * sebagai segmen secret `complete: false` — tidak pernah keluar sebagai
 * teks biasa (UI menampilkan kartu ter-mask "menerima…").
 *
 * Nilai inline PENDING di-encode menjadi code span `s3cp:<base64>` di dalam
 * potongan markdown agar paragraf tidak pecah; DOM hanya pernah melihat
 * hasil render chip — nilai mentah tidak pernah masuk DOM.
 *
 * Pure module — tanpa akses DOM/window; semua fungsi aman untuk SSR.
 */

export type SecretSegment =
  | { kind: "text"; text: string }
  | { kind: "secret"; inline: boolean; value: string; complete: boolean };

export type SecretRenderPiece =
  | { kind: "markdown"; text: string }
  | { kind: "secret-block"; value: string; complete: boolean };

const SECRET_LANG = "secret";
const SPAN_COMPLETE_PREFIX = "s3c:";
const SPAN_PENDING_PREFIX = "s3cp:";
const B64_RE = /^[A-Za-z0-9+/=]+$/;

// Opening fence: 3+ backticks at (up to 3 spaces indent) line start, info
// string may not contain backticks (CommonMark).
const FENCE_OPEN_RE = /^ {0,3}(`{3,})([^`]*)$/;
// Closing fence: 3+ backticks alone on the line (trailing spaces allowed).
const FENCE_CLOSE_RE = /^ {0,3}(`{3,})[ \t]*$/;
// Cheap pre-check so hot paths (every streamed delta) can skip parsing.
const FENCE_HINT_RE = /(^|\n) {0,3}`{3,}[ \t]*secret(\s|$)/i;

export function hasSecretMarker(text: string): boolean {
  return text.includes("%%") || FENCE_HINT_RE.test(text);
}

interface FenceMatch {
  start: number;
  /** Just past the newline ending the opener line (or text.length). */
  next: number;
  openLen: number;
  /** Line definitively carries the `secret` info string. */
  secret: boolean;
  /**
   * Stream cut the line mid-info-string and the partial info could still
   * become `secret` — treat as secret (masked) until the line ends.
   */
  tentative: boolean;
}

function fenceAtLine(text: string, start: number): FenceMatch | null {
  const nl = text.indexOf("\n", start);
  const lineEnd = nl === -1 ? text.length : nl;
  const m = FENCE_OPEN_RE.exec(text.slice(start, lineEnd));
  if (!m) return null;
  const info = m[2].trim();
  const infoLower = info.toLowerCase();
  const firstWord = info === "" ? "" : info.split(/\s+/)[0].toLowerCase();
  return {
    start,
    next: nl === -1 ? text.length : nl + 1,
    openLen: m[1].length,
    secret: firstWord === SECRET_LANG,
    tentative: nl === -1 && info !== "" && SECRET_LANG.startsWith(infoLower),
  };
}

function findFenceClose(
  text: string,
  from: number,
  openLen: number
): { start: number; end: number } | null {
  let pos = from;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl === -1 ? text.length : nl;
    const m = FENCE_CLOSE_RE.exec(text.slice(pos, lineEnd));
    if (m && m[1].length >= openLen) {
      return { start: pos, end: nl === -1 ? text.length : nl + 1 };
    }
    if (nl === -1) return null;
    pos = nl + 1;
  }
  return null;
}

interface SecretFenceRange {
  start: number;
  end: number;
  value: string;
  complete: boolean;
}

/**
 * Walk fence-open lines. Secret fences (definite or tentative while
 * streaming) become masked ranges; normal fences become protected ranges
 * so `%%` inside them is never parsed as a secret.
 */
function collectFenceRanges(text: string): {
  secret: SecretFenceRange[];
  normal: Array<{ start: number; end: number }>;
} {
  const secret: SecretFenceRange[] = [];
  const normal: Array<{ start: number; end: number }> = [];
  let pos = 0;
  while (pos < text.length) {
    const fence = fenceAtLine(text, pos);
    if (fence && (fence.secret || fence.tentative)) {
      const close = findFenceClose(text, fence.next, fence.openLen);
      if (close) {
        const value = text.slice(fence.next, close.start);
        secret.push({
          start: fence.start,
          end: close.end,
          value: value.endsWith("\n") ? value.slice(0, -1) : value,
          complete: true,
        });
        pos = close.end;
      } else {
        secret.push({
          start: fence.start,
          end: text.length,
          value: text.slice(fence.next),
          complete: false,
        });
        pos = text.length;
      }
      continue;
    }
    if (fence) {
      const close = findFenceClose(text, fence.next, fence.openLen);
      normal.push({ start: fence.start, end: close ? close.end : text.length });
      pos = close ? close.end : text.length;
      continue;
    }
    const nl = text.indexOf("\n", pos);
    pos = nl === -1 ? text.length : nl + 1;
  }
  return { secret, normal };
}

interface InlineRange {
  start: number;
  end: number;
  value: string;
  complete: boolean;
}

function isExcluded(pos: number, ranges: Array<{ start: number; end: number }>): boolean {
  return ranges.some((r) => pos >= r.start && pos < r.end);
}

/** `%%value%%` occurrences outside all fences; pending = no close on the line. */
function collectInlineRanges(
  text: string,
  excluded: Array<{ start: number; end: number }>
): InlineRange[] {
  const ranges: InlineRange[] = [];
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const i = text.indexOf("%%", searchFrom);
    if (i === -1) break;
    if (isExcluded(i, excluded)) {
      searchFrom = i + 1;
      continue;
    }
    const nl = text.indexOf("\n", i + 2);
    const j = text.indexOf("%%", i + 2);
    if (j !== -1 && (nl === -1 || j < nl)) {
      ranges.push({ start: i, end: j + 2, value: text.slice(i + 2, j), complete: true });
      searchFrom = j + 2;
    } else {
      // No close on this line: mask the rest of the line as pending (fail
      // masked) — following lines are parsed normally.
      const end = nl === -1 ? text.length : nl;
      ranges.push({ start: i, end, value: text.slice(i + 2, end), complete: false });
      searchFrom = Math.max(end, i + 2);
    }
  }
  return ranges;
}

/**
 * Raw segmentation. TEXT segments never contain secret content: fence
 * `secret` and inline `%%..%%` values are split out (pending markers yield
 * `complete: false` segments). Normal code fences stay inside text
 * untouched — they must still render as code blocks.
 */
export function segmentSecrets(text: string): SecretSegment[] {
  const fences = collectFenceRanges(text);
  const inlines = collectInlineRanges(text, [...fences.secret, ...fences.normal]);

  const ordered: Array<{ start: number; end: number; seg: SecretSegment }> = [
    ...fences.secret.map(
      (r): { start: number; end: number; seg: SecretSegment } => ({
        start: r.start,
        end: r.end,
        seg: { kind: "secret", inline: false, value: r.value, complete: r.complete },
      })
    ),
    ...inlines.map(
      (r): { start: number; end: number; seg: SecretSegment } => ({
        start: r.start,
        end: r.end,
        seg: { kind: "secret", inline: true, value: r.value, complete: r.complete },
      })
    ),
  ].sort((a, b) => a.start - b.start);

  const segments: SecretSegment[] = [];
  let cursor = 0;
  for (const r of ordered) {
    if (r.start < cursor) continue; // overlap safety — never expected
    if (r.start > cursor) segments.push({ kind: "text", text: text.slice(cursor, r.start) });
    segments.push(r.seg);
    cursor = r.end;
  }
  if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });
  return segments;
}

/* ------------------------------------------------------------------ */
/* Inline placeholder encoding (code span carrying base64 value)       */
/* ------------------------------------------------------------------ */

function utf8ToB64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToUtf8(input: string): string {
  const bin = atob(input);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Decode a code span content into a secret value. Used by the markdown
 * `code` renderer: a matching span renders as a masked chip and its raw
 * content never reaches the DOM.
 */
export function decodeSecretCodeSpan(content: string): { value: string; complete: boolean } | null {
  const complete = content.startsWith(SPAN_COMPLETE_PREFIX);
  const pending = content.startsWith(SPAN_PENDING_PREFIX);
  if (!complete && !pending) return null;
  const b64 = content.slice(complete ? SPAN_COMPLETE_PREFIX.length : SPAN_PENDING_PREFIX.length);
  if (!B64_RE.test(b64)) return null;
  try {
    return { value: b64ToUtf8(b64), complete };
  } catch {
    return null;
  }
}

/**
 * Render pieces for MarkdownMessage: block-level `secret` fences become
 * cards; inline `%%..%%` values are encoded into the surrounding markdown
 * (single-line code spans keep the paragraph intact).
 */
export function toRenderPieces(text: string): SecretRenderPiece[] {
  if (!hasSecretMarker(text)) return [{ kind: "markdown", text }];
  const pieces: SecretRenderPiece[] = [];
  let md = "";
  const flush = () => {
    if (md) {
      pieces.push({ kind: "markdown", text: md });
      md = "";
    }
  };
  for (const seg of segmentSecrets(text)) {
    if (seg.kind === "text") {
      md += seg.text;
      continue;
    }
    if (seg.inline) {
      const prefix = seg.complete ? SPAN_COMPLETE_PREFIX : SPAN_PENDING_PREFIX;
      md += "`" + prefix + utf8ToB64(seg.value) + "`";
      continue;
    }
    flush();
    pieces.push({ kind: "secret-block", value: seg.value, complete: seg.complete });
  }
  flush();
  return pieces;
}

/* ------------------------------------------------------------------ */
/* Redaction (message-level copy must never carry plaintext secrets)   */
/* ------------------------------------------------------------------ */

const REDACT_BLOCK = "[disembunyikan — buka kartu untuk menyalin]";
const REDACT_INLINE = "[teredaksi]";

export function redactSecretsForCopy(text: string): string {
  if (!hasSecretMarker(text)) return text;
  return segmentSecrets(text)
    .map((seg) => {
      if (seg.kind === "text") return seg.text;
      const placeholder = seg.inline ? REDACT_INLINE : REDACT_BLOCK;
      return seg.complete ? placeholder : `${placeholder}…`;
    })
    .join("");
}
