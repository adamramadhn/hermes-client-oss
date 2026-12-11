/**
 * What a spoken reply may say. Pure, client + server safe.
 *
 * Never spoken: fenced code, tables, URLs, JSON blobs, lists longer than 3
 * items, markdown syntax. What survives is the reply's prose.
 */

export const SHORT_SPOKEN_LIMIT = 280;
export const CODE_ONLY_LINE = "Selesai — kode siap di composer, cek teks untuk detailnya.";
export const NO_PROSE_LINE = "Selesai — cek teks untuk detailnya.";
export const SUMMARY_PREFIX = "Singkatnya, ";

const MAX_LIST_ITEMS = 3;
const DROPPED = "\u0000dropped\u0000";
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

export interface CleanedReply {
  /** Prose paragraphs, plain text. */
  paragraphs: string[];
  hadCode: boolean;
}

function inline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s>)]*[^\s>).,!?;:]>?/g, "tautan")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(\*\*|__|~~)(\S[\s\S]*?\S|\S)\1/g, "$2")
    .replace(/(^|[\s(])[*_](\S[^*_\n]*?\S|\S)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    // Emoji and arrows: TTS reads them as words ("check mark", "right arrow").
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s*(?:→|->|=>|⇒)\s*/g, ", ")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
}

function looksLikeJson(paragraph: string): boolean {
  const flat = paragraph.trim();
  return /^[[{]/.test(flat) && /[\]}]$/.test(flat) && /["':]/.test(flat);
}

export function cleanForSpeech(markdown: string): CleanedReply {
  let hadCode = /```|~~~/.test(markdown);
  // Fenced code (also an unterminated trailing fence).
  // Fenced code (also an unterminated trailing fence) becomes its own dropped block.
  const text = markdown.replace(/(```|~~~)[\s\S]*?(\1|$)/g, `\n\n${DROPPED}\n\n`);

  // Each block is either kept prose or DROPPED (code / table / long list / JSON).
  const outcomes: (string | typeof DROPPED)[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n").filter((line) => line.trim());
    if (lines.length === 0) continue;
    if (lines.length === 1 && lines[0].trim() === DROPPED) {
      outcomes.push(DROPPED);
      continue;
    }
    // Tables / indented code: drop the whole block.
    if (lines.some((line) => TABLE_RULE.test(line)) || lines.filter((line) => TABLE_ROW.test(line)).length >= 2) {
      outcomes.push(DROPPED);
      continue;
    }
    if (lines.every((line) => /^(?: {4}|\t)/.test(line))) {
      hadCode = true;
      outcomes.push(DROPPED);
      continue;
    }

    const kept: string[] = [];
    let run: string[] = [];
    let endsDropped = false;
    const flushList = () => {
      if (run.length > MAX_LIST_ITEMS) {
        // Long enumeration: not spoken, nor its lead-in ("Berikut perubahannya:").
        if (kept.length > 0 && /:\s*$/.test(kept[kept.length - 1])) kept.pop();
        endsDropped = true;
      } else if (run.length > 0) {
        // Short list: read it, each item a sentence.
        for (const item of run) {
          const clean = inline(item.replace(LIST_ITEM, ""));
          if (clean) kept.push(/[.!?…:;]$/.test(clean) ? clean : `${clean}.`);
        }
        endsDropped = false;
      }
      run = [];
    };
    for (const line of lines) {
      if (LIST_ITEM.test(line)) {
        run.push(line);
        continue;
      }
      // Continuation line of a list item belongs to that item.
      if (run.length > 0 && /^\s{2,}\S/.test(line)) {
        run[run.length - 1] += ` ${line.trim()}`;
        continue;
      }
      flushList();
      const clean = inline(line.replace(/^\s*#{1,6}\s+/, "").replace(/^\s*>\s?/, ""));
      if (clean) {
        kept.push(clean);
        endsDropped = false;
      }
    }
    flushList();

    const paragraph = kept.join(" ").replace(/\s{2,}/g, " ").trim();
    if (!paragraph || !/[\p{L}]/u.test(paragraph) || looksLikeJson(paragraph)) {
      outcomes.push(DROPPED);
      continue;
    }
    outcomes.push(paragraph);
    if (endsDropped) outcomes.push(DROPPED);
  }

  // A lead-in paragraph ("Link login (sudah menunggu kode):") whose following
  // block was dropped introduces nothing audible: drop it too.
  const paragraphs: string[] = [];
  outcomes.forEach((outcome, index) => {
    if (outcome === DROPPED) return;
    const next = outcomes[index + 1];
    if (/:\s*$/.test(outcome) && (next === DROPPED || next === undefined)) return;
    paragraphs.push(outcome);
  });
  return { paragraphs, hadCode };
}

export function proseOf(cleaned: CleanedReply): string {
  return cleaned.paragraphs.join("\n\n");
}

/** First paragraph, capped at a sentence boundary (summarizer fallback). */
export function firstParagraph(cleaned: CleanedReply, max = 400): string {
  const first = cleaned.paragraphs[0] ?? "";
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : max)}…`;
}

/** Make an LLM summary safe to speak: no markup/links, at most 2 sentences. */
export function sanitizeSummary(raw: string): string {
  let text = raw
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/<?https?:\/\/[^\s>)]*[^\s>).,!?;:]>?/g, "")
    .replace(/[`*_#>|~]/g, "")
    .replace(/^\s*(?:ringkasan|singkatnya)\s*[:,-]\s*/i, "")
    // Spoken fillers would follow "Singkatnya," awkwardly ("Singkatnya, oke, …").
    .replace(/^\s*(?:oke|ok|okay|baik|jadi|nah|ya|siap|oh)\s*[,!.]\s*/i, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim()
    .replace(/^["“'”]+|["“'”]+$/g, "")
    .trim();
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+|$)/g);
  if (sentences && sentences.length > 2) text = sentences.slice(0, 2).join("").trim();
  return text;
}

/** "Bug login sudah beres." → "Singkatnya, bug login sudah beres." (keeps acronyms/names). */
export function withSummaryPrefix(summary: string): string {
  if (/^singkatnya\b/i.test(summary)) return summary;
  const first = summary.split(/\s+/, 1)[0] ?? "";
  const keepCase = first.length > 1 && (first === first.toUpperCase() || /[A-Z]/.test(first.slice(1)));
  const body = keepCase ? summary : summary.charAt(0).toLowerCase() + summary.slice(1);
  return `${SUMMARY_PREFIX}${body}`;
}

/* ------------------------------------------------------------------ */
/* Spoken-text normalization (port dari proyek pemilik sendiri)         */
/* ------------------------------------------------------------------ */

/** a) Emoji / graphic symbols: TTS reads them as noise or foreign words. */
const GRAPHIC_SYMBOLS =
  /[\u{1F000}-\u{1FAFF}\u{1F1E6}-\u{1F1FF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu;

/** e) Unit right after a digit → spoken Indonesian unit. */
const SPOKEN_UNITS: Record<string, string> = {
  tb: "terabait",
  gb: "gigabait",
  mb: "megabait",
  kb: "kilobait",
  km: "kilometer",
  kg: "kilogram",
};

/** Rupiah: optional dot/space after Rp, an amount that must END on a digit
 * (trailing clause comma / sentence dot are left outside the match), and an
 * optional magnitude word that rides along ("Rp2 jt" → "2 juta rupiah"). */
const RUPIAH = /\brp\.?\s*(\d+(?:[.,]\d+)*)(?:\s*(juta|jt|ribu|rb)\b)?/gi;

/** b) Abbreviations whose closing dot is only swallowed when it is followed
 * by a space or end of input (a dot that merely ends the sentence survives —
 * the amount rules above already keep clause punctuation out of the match). */
const ABBREVIATIONS: [RegExp, string][] = [
  [/\b(?:dkk|dll)\.(?=\s|$)/gi, "dan lain lain"],
  [/\bdst\.(?=\s|$)/gi, "dan sebagainya"],
  [/\bs\.d\.(?=\s|$)/gi, "sampai dengan"],
  [/\bjt\.(?=\s|$)/gi, "juta"],
  [/\brb\.(?=\s|$)/gi, "ribu"],
  [/\bno\.(?=\s|$)/gi, "nomor"],
  [/\bjl\.(?=\s|$)/gi, "jalan"],
  [/\bvs\.(?=\s|$)/gi, "versus"],
  [/\butk\b/gi, "untuk"],
  [/\bdgn\b/gi, "dengan"],
];

/** g) Brand lexicon, whole-word, case-insensitive. "Hermes" alone never
 * matches — only the compound "hermes-client" does. */
const BRANDS: [RegExp, string][] = [
  [/\bshiftlive\b/gi, "Syift Live"],
  [/\bshiftstock\b/gi, "Syift Stok"],
  [/\bshifttwin\b/gi, "Syift Twin"],
  [/\binstabox\b/gi, "Insta Boks"],
  [/\bhermes-client\b/gi, "Hermes Client"],
];

/**
 * Text → what TTS should actually pronounce (Indonesian spoken form).
 * Applied ONLY on the speech path (speak-stream frames and the batch chunks
 * in speech.ts), right before the text leaves for synthesis — the on-screen
 * text is never changed. Rules run in the documented order (a…h) and the
 * result is idempotent, so batch-fallback tails can be normalized twice.
 */
export function normalizeSpokenText(text: string): string {
  let out = text;
  // a) Emoji / graphic symbols.
  out = out.replace(GRAPHIC_SYMBOLS, "");
  // b) Whole-word abbreviations, case-insensitive.
  for (const [pattern, expansion] of ABBREVIATIONS) out = out.replace(pattern, expansion);
  // c) Rupiah (must run after b: "s.d." → "sampai dengan", "jt." → "juta").
  out = out.replace(RUPIAH, (_match: string, amount: string, magnitude?: string) => {
    const scale = magnitude === undefined ? "" : /^(?:jt|juta)$/i.test(magnitude) ? "juta " : "ribu ";
    return `${amount} ${scale}rupiah`;
  });
  // d) Percent, only after a digit.
  out = out.replace(/(\d)\s*%/g, "$1 persen");
  // e) Units and degrees, only when they follow a digit (a single space is
  // tolerated: "5 GB" is how people write it; "bank GB" has no digit before).
  out = out
    .replace(/(\d)\s?°\s?C\b/gi, "$1 derajat celsius")
    .replace(/(\d)\s?°/g, "$1 derajat")
    .replace(/(\d)\s?(tb|gb|mb|kb|km|kg)\b/gi, (_match: string, digits: string, unit: string) =>
      `${digits} ${SPOKEN_UNITS[unit.toLowerCase()] ?? unit}`
    );
  // f) Symbols.
  out = out.replace(/&/g, " dan ").replace(/\+/g, " plus ");
  // g) Brand lexicon.
  for (const [pattern, spoken] of BRANDS) out = out.replace(pattern, spoken);
  // h) Tidy double spaces (emoji/symbol stripping can leave them) + trim.
  return out.replace(/\s{2,}/g, " ").trim();
}
