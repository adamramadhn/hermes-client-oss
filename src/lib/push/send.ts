/**
 * SERVER-ONLY Web Push sender (VAPID). Payloads are encrypted by web-push
 * (aes128gcm). Subscriptions answering 404/410 are pruned; other failures are
 * counted and logged (status code + 8-char endpoint hash only — never the
 * endpoint, keys, or payload). Never throws. Keys come from env only.
 */
import { createHash } from "node:crypto";

import { sendNotification, type WebPushError } from "web-push";

import { listSubscriptions, removeSubscriptions } from "@/lib/push/store";

export interface PushPayload {
  title: string;
  message: string;
  tags?: string[];
  /** 1–5 (ntfy scale). ≥4 → requireInteraction in the service worker. */
  priority?: number;
  /** Path opened on click, e.g. /s/<id>. */
  url?: string;
  /**
   * Notification tag (sw.js): same tag replaces the earlier notification on the
   * device. Omitted → the service worker uses `url` (legacy behaviour).
   */
  tag?: string;
}

export interface SendOptions {
  /** Web Push `Topic`: the push service keeps only the newest undelivered message per topic. */
  topic?: string;
  /** Logger for failures (default console.warn). */
  log?: (message: string) => void;
}

export interface SendResult {
  /** Devices that accepted the message. */
  sent: number;
  /** Subscriptions that existed when sending. */
  total: number;
  /** Subscriptions pruned because they answered 404/410. */
  gone: number;
  /** Other failures (network, 4xx/5xx, timeouts). */
  failed: number;
}

const TOPIC_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** Short, non-reversible id for logs: the endpoint URL itself is a capability. */
export function endpointHash(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex").slice(0, 8);
}

export function webPushConfig() {
  const publicKey = (process.env.VAPID_PUBLIC || "").trim();
  const privateKey = (process.env.VAPID_PRIVATE || "").trim();
  const contact = (process.env.VAPID_CONTACT || "").trim();
  // VAPID subject must be a mailto: or https: URL.
  const subject = !contact ? "" : /^(mailto:|https:)/.test(contact) ? contact : `mailto:${contact}`;
  return { publicKey, privateKey, subject, enabled: Boolean(publicKey && privateKey && subject) };
}

/** Send to every stored subscription. Never throws. */
export async function sendWebPush(payload: PushPayload, options: SendOptions = {}): Promise<SendResult> {
  const log = options.log ?? ((message: string) => console.warn(message));
  const { publicKey, privateKey, subject, enabled } = webPushConfig();
  if (!enabled) return { sent: 0, total: 0, gone: 0, failed: 0 };
  let subs: Awaited<ReturnType<typeof listSubscriptions>>;
  try {
    subs = await listSubscriptions();
  } catch {
    log("[push] subscription store unreadable");
    return { sent: 0, total: 0, gone: 0, failed: 0 };
  }
  const body = JSON.stringify(payload);
  const topic = options.topic && TOPIC_RE.test(options.topic) ? options.topic : undefined;
  const gone: string[] = [];
  let sent = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, body, {
          vapidDetails: { subject, publicKey, privateKey },
          TTL: 60 * 60,
          urgency: (payload.priority ?? 3) >= 4 ? "high" : "normal",
          timeout: 10_000,
          ...(topic ? { topic } : {}),
        });
        sent += 1;
      } catch (error) {
        const status = (error as Partial<WebPushError> | null)?.statusCode;
        if (status === 404 || status === 410) {
          gone.push(sub.endpoint);
          log(`[push] subscription ${endpointHash(sub.endpoint)} gone (${status}), removing`);
        } else {
          failed += 1;
          log(`[push] send to ${endpointHash(sub.endpoint)} failed (${typeof status === "number" ? status : "network"})`);
        }
      }
    })
  );
  if (gone.length > 0) {
    await removeSubscriptions(gone).catch(() => log("[push] could not prune gone subscriptions"));
  }
  return { sent, total: subs.length, gone: gone.length, failed };
}
