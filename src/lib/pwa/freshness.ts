/**
 * Pure freshness logic for the installed PWA: when to refetch on resume,
 * when a server build differs from the running bundle, when an auto-reload
 * is safe, and how to fold a re-pulled transcript into the live one.
 * No DOM access here — everything is unit-testable in node.
 */
import type { LiveMessage } from "@/lib/gateway/types";

/** Minimum gap between two resume-triggered refetches of the same thing. */
export const RESUME_MIN_INTERVAL_MS = 3_000;
/** Background poll cadence for the sessions list (visible documents only). */
export const SESSIONS_POLL_MS = 30_000;
/** Build-id check cadence while visible. */
export const BUILD_CHECK_MS = 60_000;
/** Hidden at least this long → the SSE socket may be a silent zombie: reopen. */
export const LONG_HIDDEN_MS = 30_000;
/** No send/stream/input for this long → an auto-reload will not surprise anyone. */
export const AUTO_RELOAD_IDLE_MS = 20_000;
/** A send this recent may not be persisted yet — skip transcript resync. */
export const RESYNC_AFTER_SEND_GRACE_MS = 10_000;

export type ResumeKind = "visible" | "focus" | "pageshow" | "online";

/**
 * Throttle gate: true when a refetch may run now. A hidden document never
 * refetches (the visible transition will trigger it instead).
 */
export function shouldRefetch(input: {
  now: number;
  lastAt: number | null;
  visible: boolean;
  minIntervalMs?: number;
}): boolean {
  if (!input.visible) return false;
  if (input.lastAt === null) return true;
  return input.now - input.lastAt >= (input.minIntervalMs ?? RESUME_MIN_INTERVAL_MS);
}

/** Both ids known, real (not dev), and different. */
export function isNewBuild(current: string | null | undefined, server: string | null | undefined): boolean {
  if (!current || !server) return false;
  if (current === "development" || server === "development") return false;
  return current !== server;
}

/**
 * Auto-reload only when nothing could be lost or interrupted: visible, no
 * turn streaming / voice in progress, idle long enough, and not already
 * auto-reloaded once for this server build (anti-loop).
 */
export function shouldAutoReload(input: {
  visible: boolean;
  busy: boolean;
  idleMs: number;
  serverBuildId: string;
  reloadedFor: string | null;
  idleThresholdMs?: number;
}): boolean {
  if (!input.visible || input.busy) return false;
  if (input.reloadedFor === input.serverBuildId) return false;
  return input.idleMs >= (input.idleThresholdMs ?? AUTO_RELOAD_IDLE_MS);
}

/** Transcript resync is only safe while the view holds no in-flight state. */
export function canResyncTranscript(input: {
  streaming: boolean;
  hasLiveTurn: boolean;
  sending: boolean;
  now: number;
  lastSendAt: number;
}): boolean {
  if (input.streaming || input.hasLiveTurn || input.sending) return false;
  return input.now - input.lastSendAt >= RESYNC_AFTER_SEND_GRACE_MS;
}

const signatureOf = (message: LiveMessage) =>
  `${message.role}\u0000${message.status ?? ""}\u0000${message.text}`;

const isOptimisticUser = (message: LiveMessage) =>
  message.role === "user" && message.id.startsWith("live-user-");

/**
 * Fold a freshly fetched transcript into the current list. Returns null when
 * nothing visible changed (no re-render, no scroll jump). Trailing optimistic
 * user bubbles that the server does not know yet are kept at the end.
 */
export function mergeResyncedTranscript(
  current: LiveMessage[],
  server: LiveMessage[]
): LiveMessage[] | null {
  const serverUserTexts = new Set(
    server.filter((message) => message.role === "user").slice(-5).map((message) => message.text.trim())
  );
  const pending: LiveMessage[] = [];
  for (let index = current.length - 1; index >= 0; index -= 1) {
    const message = current[index];
    if (!isOptimisticUser(message)) break;
    if (!serverUserTexts.has(message.text.trim())) pending.unshift(message);
  }
  const next = pending.length > 0 ? [...server, ...pending] : server;
  if (next.length === current.length && next.every((message, i) => signatureOf(message) === signatureOf(current[i]))) {
    return null;
  }
  return next;
}
