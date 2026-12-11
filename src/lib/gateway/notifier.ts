/**
 * SERVER-ONLY push notifier: relays gateway events to native Web Push
 * (primary, lib/push/send.ts) and — only when NTFY_ENABLED=true — to the
 * self-hosted ntfy (legacy channel, kept but disabled by default).
 *
 * - `approval.request` → "Approval needed" (priority 4, warning tag).
 * - `message.complete` → "Turn finished" (priority 3) only when the turn ran
 *   longer than 60s, measured from the matching `message.start`.
 *
 * Events only fan out for sessions the manager socket has attached, so the
 * notifier periodically attaches sessions the gateway reports as active.
 *
 * Secrets (NTFY_TOKEN) come from env only and are never logged; message bodies
 * are never logged either. Publish failures are silent by design.
 */
import { fetchGatewaySessions, getGatewayManager } from "@/lib/gateway/server";
import type { ApprovalRequestPayload, GatewayEvent } from "@/lib/gateway/types";
import { sendWebPush, webPushConfig } from "@/lib/push/send";

const LONG_TURN_MS = 60_000;
const ACTIVE_SCAN_MS = 30_000;
const TITLE_TTL_MS = 60_000;

export function ntfyConfig() {
  const url = (process.env.NTFY_URL || "").trim().replace(/\/+$/, "");
  const topic = (process.env.NTFY_TOPIC || "").trim();
  const token = (process.env.NTFY_TOKEN || "").trim();
  // Legacy channel: off unless explicitly NTFY_ENABLED=true.
  const on = (process.env.NTFY_ENABLED || "").trim().toLowerCase() === "true";
  return { url, topic, token, enabled: on && Boolean(url && topic && token) };
}

export interface NtfyMessage {
  title: string;
  message: string;
  priority?: number;
  tags?: string[];
  /** Deep link opened when the notification is tapped. */
  click?: string;
}

/**
 * Publish one message: POST $NTFY_URL/$NTFY_TOPIC with a plain-text body and
 * Title / Priority / Tags / Click headers (the path form the Android app
 * subscribes to). Never throws; failures are silent.
 */
export async function publishNtfy(msg: NtfyMessage): Promise<boolean> {
  const { url, topic, token, enabled } = ntfyConfig();
  if (!enabled) return false;
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain; charset=utf-8",
      Title: msg.title,
    };
    if (msg.priority) headers.Priority = String(msg.priority);
    if (msg.tags?.length) headers.Tags = msg.tags.join(",");
    if (msg.click) headers.Click = msg.click;
    const response = await fetch(`${url}/${encodeURIComponent(topic)}`, {
      method: "POST",
      headers,
      body: msg.message,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Fan one notification out to every enabled channel. Never throws. */
export async function notifyAll(msg: NtfyMessage & { url?: string }): Promise<{ webPush: number; ntfy: boolean }> {
  const [push, ntfy] = await Promise.all([
    sendWebPush({
      title: msg.title,
      message: msg.message,
      tags: msg.tags,
      priority: msg.priority,
      url: msg.url,
    }).catch(() => ({ sent: 0, total: 0 })),
    publishNtfy(msg),
  ]);
  return { webPush: push.sent, ntfy };
}

function truncate(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const store = globalThis as typeof globalThis & { __hermesNotifierStarted?: boolean };

export function startNotifier(): void {
  if (store.__hermesNotifierStarted || (!webPushConfig().enabled && !ntfyConfig().enabled)) return;
  store.__hermesNotifierStarted = true;

  const manager = getGatewayManager();
  const turnStart = new Map<string, number>();
  const notifiedPrompts = new Set<string>();
  let titles = new Map<string, string>();
  let titlesAt = 0;

  const publicBase = (process.env.PWA_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  const clickFor = (sessionId: string) =>
    publicBase ? `${publicBase}/s/${encodeURIComponent(sessionId)}` : undefined;

  const refreshSessions = async () => {
    const result = await fetchGatewaySessions(60);
    if (!result.ok) return [];
    titles = new Map(result.data.sessions.map((row) => [row.id, row.title?.trim() || "Untitled session"]));
    titlesAt = Date.now();
    return result.data.sessions;
  };

  const titleFor = async (sessionId: string) => {
    if (Date.now() - titlesAt > TITLE_TTL_MS || !titles.has(sessionId)) await refreshSessions();
    return titles.get(sessionId) ?? "Hermes";
  };

  manager.subscribeToEvents((event: GatewayEvent) => {
    const sessionId = event.session_id;
    if (!sessionId) return;
    void (async () => {
      switch (event.type) {
        case "message.start":
          turnStart.set(sessionId, Date.now());
          break;
        case "message.complete": {
          const started = turnStart.get(sessionId);
          turnStart.delete(sessionId);
          if (started === undefined || Date.now() - started <= LONG_TURN_MS) break;
          const minutes = Math.round((Date.now() - started) / 60_000);
          await notifyAll({
            title: "Turn finished",
            message: `${await titleFor(sessionId)}: done after ${minutes < 1 ? "1" : minutes} min`,
            priority: 3,
            tags: ["white_check_mark"],
            click: clickFor(sessionId),
            url: `/s/${encodeURIComponent(sessionId)}`,
          });
          break;
        }
        case "approval.request": {
          const payload = (event.payload ?? {}) as Partial<ApprovalRequestPayload>;
          const key = `${sessionId}:${payload.prompt_id ?? ""}`;
          if (notifiedPrompts.has(key)) break;
          notifiedPrompts.add(key);
          if (notifiedPrompts.size > 500) notifiedPrompts.clear();
          const summary = payload.command || payload.description || "A command needs approval";
          await notifyAll({
            title: "Approval needed",
            message: truncate(`${await titleFor(sessionId)}: ${summary}`),
            priority: 4,
            tags: ["warning"],
            click: clickFor(sessionId),
            url: `/s/${encodeURIComponent(sessionId)}`,
          });
          break;
        }
      }
    })();
  });

  // Attach sessions that are running so their events reach this socket even
  // when no PWA tab has them open.
  const scan = async () => {
    if (!manager.connected) return;
    const rows = await refreshSessions();
    for (const row of rows) {
      if (row.is_active && !row.is_internal_child && !manager.isAttached(row.id)) {
        await manager.resumeSession(row.id);
      }
    }
  };
  manager.subscribeToState((connected) => {
    if (connected) void scan();
  });
  setInterval(() => void scan(), ACTIVE_SCAN_MS).unref?.();
  manager.ensureConnected();
}
