/** Minimal types for web-push@4 (ESM, ships no declarations). */
declare module "web-push" {
  export interface PushSubscriptionJSON {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }
  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }
  export interface RequestOptions {
    vapidDetails?: VapidDetails;
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    topic?: string;
    timeout?: number;
  }
  export interface SendResult {
    statusCode: number;
    body: string;
    headers: Record<string, string>;
  }
  export class WebPushError extends Error {
    statusCode: number;
    endpoint: string;
  }
  export function sendNotification(
    subscription: PushSubscriptionJSON,
    payload?: string | Buffer | null,
    options?: RequestOptions
  ): Promise<SendResult>;
}
