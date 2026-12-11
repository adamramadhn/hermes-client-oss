/**
 * Fixed-window in-memory rate limiter keyed by client IP. Per-process (one
 * Next server); good enough for a single-user companion API.
 */
export interface RateLimiter {
  /** True when the request is allowed (and counts it). */
  hit(key: string, now?: number): boolean;
  size(): number;
}

export function createRateLimiter(limit: number, windowMs: number): RateLimiter {
  const buckets = new Map<string, { start: number; count: number }>();
  let lastSweep = 0;
  return {
    hit(key, now = Date.now()) {
      // Drop expired buckets now and then so the map cannot grow unbounded.
      if (now - lastSweep > windowMs) {
        lastSweep = now;
        for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k);
      }
      const bucket = buckets.get(key);
      if (!bucket || now - bucket.start >= windowMs) {
        buckets.set(key, { start: now, count: 1 });
        return true;
      }
      if (bucket.count >= limit) return false;
      bucket.count += 1;
      return true;
    },
    size: () => buckets.size,
  };
}

/** Client IP behind nginx / Cloudflare (first hop of X-Forwarded-For). */
export function clientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return headers.get("x-real-ip")?.trim() || "unknown";
}

export const WIDGET_RATE_LIMIT = 60;
export const WIDGET_RATE_WINDOW_MS = 60_000;
