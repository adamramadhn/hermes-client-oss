/**
 * Pure mapping helpers between gateway wire shapes and PWA UI shapes.
 * Client-safe (no Node APIs, no env access).
 */
import type { PwaSession, LiveMessage } from "@/lib/gateway/types";
import { classifyUserRow, isInternalNoticeText } from "@/lib/gateway/internal-notice";
import {
  appendThought,
  finishTurn,
  historyAssistant,
  historyTool,
  newTurn,
  type HistoryCalls,
  type TurnActivity,
} from "@/lib/turn-activity/model";
import type {
  GatewaySessionRow,
  GatewaySessionsResponse,
  GatewayMessagesResponse,
  GatewayTranscriptMessage,
} from "@/lib/gateway/types";

export function relativeTime(epochSeconds?: number | null): string {
  if (!epochSeconds) return "";
  const seconds = Date.now() / 1000 - epochSeconds;
  if (seconds < 90) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${Math.max(1, hours)}h`;
  const days = Math.round(hours / 24);
  if (days < 2) return "yesterday";
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

/** Fallback copy (English, shared with the rail); the homescreen localizes it. */
export const UNTITLED_TITLE = "Untitled session";
export const NO_MESSAGES_PREVIEW = "No messages yet";

export function mapSessionRow(row: GatewaySessionRow): PwaSession {
  const lastActive = row.last_active ?? row.ended_at ?? row.started_at;
  return {
    id: row.id,
    title: row.title?.trim() || UNTITLED_TITLE,
    // `is_active` on the gateway row means "the active profile row", not
    // "a turn is running" (it is true on empty sessions too), so a cold load
    // never claims activity. The live status is overlaid client-side from
    // the event stream (see lib/gateway/activity.ts).
    status: "idle",
    time: relativeTime(lastActive),
    preview:
      (row.preview?.trim() && !isInternalNoticeText(row.preview) ? row.preview.trim() : "") ||
      (row.message_count ? `${row.message_count} messages` : NO_MESSAGES_PREVIEW),
    // Wire is epoch SECONDS; kept numeric for day grouping / home stats.
    ...(typeof lastActive === "number" && Number.isFinite(lastActive) && lastActive > 0 ? { lastActiveAt: lastActive * 1000 } : {}),
  };
}

export function mapSessionsResponse(data: GatewaySessionsResponse): PwaSession[] {
  return (data.sessions ?? [])
    .filter((row) => !row.is_internal_child && !row.archived)
    .map(mapSessionRow);
}

function messageText(message: GatewayTranscriptMessage): string {
  const raw = message.text ?? message.content;
  if (typeof raw === "string") return raw;
  if (raw == null) return "";
  // Persisted rows sometimes carry structured content arrays; stringify the
  // text-ish parts, fall back to JSON.
  if (Array.isArray(raw)) {
    const parts = raw
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const record = part as Record<string, unknown>;
          if (typeof record.text === "string") return record.text;
        }
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("");
  }
  try {
    return JSON.stringify(raw);
  } catch {
    return String(raw);
  }
}

/**
 * A user turn with images is stored as the gateway's vision wrapper(s)
 * followed by the user's own text:
 *   [The user sent an image~ …description…]\n[If you need a closer look, use
 *   vision_analyze with image_url: <root>/<sha256>/<file> ~]\n\n<text>
 * Returns the user's text plus /api/gw/media URLs for each image.
 */
const IMAGE_BLOCK =
  /\[The user sent an image~[\s\S]*?\]\s*\[If you need a closer look, use vision_analyze with image_url: (\S+) ~\]\s*/g;

export function splitImageWrapper(text: string): { text: string; images: string[] } {
  if (!text.startsWith("[The user sent an image~")) return { text, images: [] };
  const images: string[] = [];
  let end = 0;
  IMAGE_BLOCK.lastIndex = 0;
  for (let m = IMAGE_BLOCK.exec(text); m && m.index === end; m = IMAGE_BLOCK.exec(text)) {
    end = IMAGE_BLOCK.lastIndex;
    const ref = /([0-9a-f]{64}\/[^/\s]+)$/i.exec(m[1]);
    if (ref) images.push(`/api/gw/media?ref=${encodeURIComponent(ref[1])}`);
  }
  if (end === 0) return { text, images: [] };
  return { text: text.slice(end).trim(), images };
}

const HIDDEN_DISPLAY_KINDS = new Set(["hidden"]);

/**
 * Transcript rows → timeline messages. Everything between a user row and the
 * assistant's final reply (assistant rows carrying `tool_calls` + reasoning,
 * `tool` result rows) folds into that reply's `activity`, so a reloaded
 * session shows the same "Worked for …" blocks the live stream built.
 */
export function mapTranscript(data: GatewayMessagesResponse): LiveMessage[] {
  const out: LiveMessage[] = [];
  const calls: HistoryCalls = new Map();
  let turn: TurnActivity | null = null;
  let lastAt: number | undefined;

  const rowId = (message: GatewayTranscriptMessage) =>
    String(message.row_id ?? message.id ?? `${message.role}-${out.length}-${message.timestamp ?? ""}`);

  /** A turn that ended without a text reply still gets its block. */
  const flush = (partial: boolean) => {
    if (turn && turn.entries.length > 0) {
      const activity: TurnActivity = partial
        ? { ...turn, running: false, partial: true, endedAt: lastAt }
        : finishTurn(turn, { at: lastAt, status: "interrupted" });
      out.push({ id: `${activity.id}-reply`, role: "assistant", text: "", status: "complete", ts: lastAt, activity });
    }
    turn = null;
  };

  for (const message of data.messages ?? []) {
    if (message.display_kind && HIDDEN_DISPLAY_KINDS.has(message.display_kind)) continue;
    const row = message as unknown as Record<string, unknown>;
    const at = message.timestamp ? message.timestamp * 1000 : undefined;
    const raw = messageText(message).trim();

    if (message.role === "user") {
      flush(false);
      const kind = classifyUserRow(message, raw);
      turn = newTurn(`turn-${rowId(message)}`, at, false);
      lastAt = at;
      if (kind.type === "notice") {
        // Gateway machinery (process done, delegation result): a compact
        // system card on the agent side, never the user's bubble. The agent's
        // reaction to it folds into the turn that follows, as usual.
        out.push({ id: rowId(message), role: "notice", text: kind.notice.summary, notice: kind.notice, status: "complete", ts: at });
        continue;
      }
      const { text, images } = splitImageWrapper(kind.text);
      if (!text && images.length === 0) continue;
      out.push({
        ...(images.length > 0 ? { images } : {}),
        id: rowId(message),
        role: "user",
        text,
        status: "complete",
        ts: at,
      });
      continue;
    }

    if (message.role === "tool") {
      turn = historyTool(turn ?? newTurn(`turn-${rowId(message)}`, at, false), row, raw, at, calls);
      lastAt = at;
      continue;
    }

    if (message.role === "assistant") {
      const hasCalls = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
      if (hasCalls) {
        turn = historyAssistant(turn ?? newTurn(`turn-${rowId(message)}`, at, false), row, raw, at, calls);
        lastAt = at;
        continue;
      }
      // The turn's final reply (reasoning of the last model call rides on it).
      const reasoning = typeof row.reasoning_content === "string" ? row.reasoning_content : row.reasoning;
      let current: TurnActivity | null = turn;
      if (typeof reasoning === "string" && reasoning.trim()) {
        current = appendThought(current ?? newTurn(`turn-${rowId(message)}`, at, false), reasoning.trim(), at);
      }
      const activity =
        current && current.entries.length > 0
          ? { ...finishTurn(current, { at, status: "complete" }), approx: true }
          : undefined;
      turn = null;
      lastAt = at;
      if (!raw && !activity) continue;
      out.push({
        id: rowId(message),
        role: "assistant",
        text: raw,
        status: "complete",
        ts: at,
        ...(activity ? { activity } : {}),
      });
      continue;
    }

    // system (and anything else) renders inline without breaking the turn.
    if (!raw) continue;
    out.push({
      id: rowId(message),
      role: message.role,
      text: raw,
      toolName: message.tool_name ?? message.name ?? undefined,
      status: "complete",
      ts: at,
    });
  }
  // Transcript tail without a reply: the turn may still be running.
  flush(true);
  return out;
}
