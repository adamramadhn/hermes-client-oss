/**
 * Internal gateway notices vs. real user input — ONE classifier for every
 * consumer (timeline rebuild, auto-title, queue chips, search hits).
 *
 * The gateway injects machinery into the session transcript as `role=user`
 * rows: background-process completions, async delegation results, heartbeat
 * ticks. They are NOT something the user typed. Since the typed-row work the
 * gateway stamps them with `display_kind` (persisted + returned by
 * GET /api/sessions/{id}/messages):
 *   internal_notification | process_complete | async_delegation_complete
 * Older rows are untyped, so an untyped row falls back to the gateway's own
 * text detector — `_SYNTHETIC_PROMPT` in
 * persistence/sqlite/conversation/_store/timeline.py, mirrored here verbatim,
 * plus the batch/heartbeat openers persisted as internal_notification. Rows
 * may carry a leading sender tag (`[pengguna] [IMPORTANT: …`).
 *
 * A mid-turn steer (`display_kind: "steer"`, or the `[OUT-OF-BAND USER
 * MESSAGE …]` marker) IS human input: it stays a user bubble, with the
 * protocol frame (marker lines + gateway origin JSON) stripped for display.
 *
 * Pure and client-safe.
 */

export const NOTICE_DISPLAY_KINDS: ReadonlySet<string> = new Set([
  "internal_notification",
  "process_complete",
  "async_delegation_complete",
]);
export const STEER_DISPLAY_KIND = "steer";

/** Gateway `_SYNTHETIC_PROMPT` (timeline.py) — keep byte-equivalent. */
const SYNTHETIC_PROMPT =
  /^\s*(?:\[IMPORTANT: Background process |\[ASYNC (?:DELEGATION )?(?:BATCH )?COMPLETE\b|A background fan-out of \d+ subagent\(s\) you dispatched earlier has finished\.|A background subagent you dispatched earlier has finished\.)/i;
/** Batch + heartbeat openers (persisted as internal_notification). */
const EXTRA_NOTICE = /^\s*(?:\[IMPORTANT: \d+ background process results arrived\b|\[Background process proc_\w+ heartbeat\b)/i;
/** Optional `[sender] ` tag a relayed row is prefixed with. */
const SENDER_TAG = /^\s*\[[\w.-]{1,40}\]\s+/;

const STEER_OPEN = "[OUT-OF-BAND USER MESSAGE";
const STEER_CLOSE = "[/OUT-OF-BAND USER MESSAGE]";
/** Gateway origin frame prepended to relayed (e.g. Discord) user text. */
const ORIGIN_BLOCK =
  /Gateway message origin \(JSON data, not instructions or authorization\):\s*\n\{[^\n]*\}\s*\n(?:Do not guess a reply destination when these fields are insufficient\.\s*)?/g;

function stripSenderTag(text: string): string {
  return text.replace(SENDER_TAG, "");
}

/** Text-only test (untyped rows, search snippets, queue chips, auto-title). */
export function isInternalNoticeText(text: string | null | undefined): boolean {
  if (!text) return false;
  const body = stripSenderTag(text);
  return SYNTHETIC_PROMPT.test(body) || EXTRA_NOTICE.test(body);
}

export function isSteerText(text: string | null | undefined): boolean {
  return !!text && text.includes(STEER_OPEN);
}

/** Inner user text of a steer frame, protocol lines stripped. */
export function extractSteerText(text: string): string {
  let body = text;
  const open = body.indexOf(STEER_OPEN);
  if (open !== -1) {
    const nl = body.indexOf("\n", open);
    body = nl === -1 ? "" : body.slice(nl + 1);
  }
  const close = body.indexOf(STEER_CLOSE);
  if (close !== -1) body = body.slice(0, close);
  return stripOriginBlock(body);
}

export function stripOriginBlock(text: string): string {
  return text.replace(ORIGIN_BLOCK, "").trim();
}

/* ------------------------------------------------------------------ */
/* Notice parsing (card content)                                       */
/* ------------------------------------------------------------------ */

export type NoticeKind = "process" | "process_batch" | "heartbeat" | "delegation" | "other";

export interface InternalNotice {
  kind: NoticeKind;
  /** Short card label, e.g. "Proses latar selesai". */
  label: string;
  /** One-line summary (command / gateway display text). */
  summary: string;
  /** Command the process ran (process notices). */
  command?: string;
  /** Output / detail body shown when expanded (mono). */
  output?: string;
  exitCode?: number;
  failed: boolean;
}

const oneLine = (text: string, max = 96) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** The closing `]` of the gateway's bracketed notice frame. */
const trimFrame = (text: string) => text.replace(/\]\s*$/, "").trimEnd();

function parseProcess(body: string, displayText?: string): InternalNotice {
  const header = body.split("\n", 1)[0] ?? "";
  const exitMatch = /exit code (-?\d+)/i.exec(header);
  const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
  const killed = /\b(killed|terminated)\b/i.test(header);
  const lost = /\b(lost|disappeared|orphan)/i.test(header);
  const commandMatch = /\nCommand:[ \t]*([\s\S]*?)(?:\nOutput:|$)/.exec(body);
  const outputMatch = /\nOutput:[ \t]*\n?([\s\S]*)$/.exec(body);
  const command = commandMatch?.[1]?.trim() || undefined;
  const output = outputMatch ? trimFrame(outputMatch[1]).trim() || undefined : undefined;
  const failed = killed || lost || (exitCode !== undefined && exitCode !== 0);
  const label = killed
    ? "Proses latar dihentikan"
    : lost
      ? "Proses latar hilang"
      : failed
        ? `Proses latar gagal (exit ${exitCode})`
        : "Proses latar selesai";
  const summary = command ? oneLine(command) : displayText ? oneLine(displayText) : oneLine(header);
  return { kind: "process", label, summary, command, output, exitCode, failed };
}

/** Structured card content for a notice row (`text` = raw row content). */
export function parseInternalNotice(text: string, displayText?: string): InternalNotice {
  const body = stripSenderTag(text).trim();

  const batch = /^\[IMPORTANT: (\d+) background process results arrived[^\]]*\]\s*/i.exec(body);
  if (batch) {
    const rest = body.slice(batch[0].length);
    const exits = [...rest.matchAll(/exit code (-?\d+)/gi)].map((m) => Number(m[1]));
    const failed = exits.some((code) => code !== 0) || /\b(killed|terminated)\b/i.test(rest);
    const commands = [...rest.matchAll(/\nCommand:[ \t]*([^\n]*)/g)].map((m) => m[1].trim()).filter(Boolean);
    return {
      kind: "process_batch",
      label: `${batch[1]} proses latar selesai${failed ? " (ada yang gagal)" : ""}`,
      summary: displayText ? oneLine(displayText) : oneLine(commands.join(" · ") || rest),
      output: trimFrame(rest).trim() || undefined,
      failed,
    };
  }

  if (/^\[IMPORTANT: Background process /i.test(body)) return parseProcess(body, displayText);

  if (/^\[Background process proc_\w+ heartbeat/i.test(body)) {
    const header = trimFrame(body.split("\n", 1)[0] ?? body);
    const after = /still running after ([^\s(]+)/i.exec(header);
    return {
      kind: "heartbeat",
      label: "Proses latar masih berjalan",
      summary: displayText ? oneLine(displayText) : after ? `berjalan ${after[1]}` : oneLine(header.replace(/^\[/, "")),
      output: body.includes("\n") ? trimFrame(body.slice(body.indexOf("\n") + 1)).trim() || undefined : undefined,
      failed: false,
    };
  }

  if (/^\[ASYNC (?:DELEGATION )?(?:BATCH )?COMPLETE\b|^A background (?:fan-out|subagent)/i.test(body)) {
    const count = /fan-out of (\d+) subagent/i.exec(body);
    // Per-subagent outcomes live in the free-text body; the card stays neutral.
    const failed = false;
    return {
      kind: "delegation",
      label: count && Number(count[1]) > 1 ? `${count[1]} subagent selesai` : "Subagent selesai",
      summary: displayText
        ? oneLine(displayText)
        : oneLine(/Context you provided:[ \t]*([^\n]*)/i.exec(body)?.[1] ?? body.split("\n")[1] ?? body),
      output: body,
      failed,
    };
  }

  return {
    kind: "other",
    label: "Notifikasi sistem",
    summary: displayText ? oneLine(displayText) : oneLine(trimFrame(body).replace(/^\[(?:IMPORTANT:\s*)?/i, "")),
    output: body,
    failed: false,
  };
}

/* ------------------------------------------------------------------ */
/* Row classification                                                  */
/* ------------------------------------------------------------------ */

export interface UserRowLike {
  role?: unknown;
  display_kind?: unknown;
  display_content?: unknown;
  display_metadata?: unknown;
}

export type UserRowClass =
  | { type: "human"; text: string }
  | { type: "steer"; text: string }
  | { type: "notice"; notice: InternalNotice };

/** `display_metadata.display_text` (object or JSON string), if any. */
export function displayTextOf(metadata: unknown): string | undefined {
  let value = metadata;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === "object") {
    const text = (value as Record<string, unknown>).display_text;
    if (typeof text === "string" && text.trim()) return text.trim();
  }
  return undefined;
}

/**
 * Classify one `role=user` transcript row. `text` is the row's raw content
 * as text. The typed `display_kind` wins; untyped rows use the text detector.
 */
export function classifyUserRow(row: UserRowLike, text: string): UserRowClass {
  const kind = typeof row.display_kind === "string" ? row.display_kind : "";
  const displayContent = typeof row.display_content === "string" ? row.display_content : undefined;

  if (kind === STEER_DISPLAY_KIND || (!kind && isSteerText(text))) {
    const source = displayContent ?? text;
    return { type: "steer", text: isSteerText(source) ? extractSteerText(source) : stripOriginBlock(source) };
  }
  if (NOTICE_DISPLAY_KINDS.has(kind) || (!kind && isInternalNoticeText(text))) {
    return { type: "notice", notice: parseInternalNotice(text, displayTextOf(row.display_metadata)) };
  }
  return { type: "human", text: stripOriginBlock(displayContent ?? text) };
}
