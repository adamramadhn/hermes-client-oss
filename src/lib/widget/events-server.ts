/**
 * Widget SSE (GET /api/widget/events): subscriber registry, coalescing and
 * keepalive, plus the request handler. Every dependency is injected so tests
 * drive it with fake timers and no gateway.
 *
 * - `state` = the exact /api/widget/summary JSON, recomputed AT SEND TIME via
 *   the shared collect (never a cached raw event). Sent on connect, then at
 *   most once per `coalesceMs` after change notifications (trailing: a change
 *   arriving mid-window or mid-recompute triggers one more send, so the
 *   latest state always goes out).
 * - `ping` every `pingMs`, no recompute.
 * - At most `maxPerIp` open streams per client IP (no 60/min rate limit here).
 * The token is never logged or echoed.
 */
import { bearerMatches } from "@/lib/widget/auth";
import { clientIp } from "@/lib/widget/rate-limit";
import { toPublicSummary, type WidgetSummary, type WidgetSummaryInternal } from "@/lib/widget/summary";

export const EVENTS_COALESCE_MS = 1_000;
export const EVENTS_PING_MS = 25_000;
export const EVENTS_MAX_PER_IP = 8;

type Collected = { ok: true; summary: WidgetSummaryInternal } | { ok: false; reason: string };
export type SseSend = (event: "state" | "ping", data: unknown) => void;

export interface WidgetEventHubOptions {
  /** Shared summary collect (cached / de-duplicated). */
  collect: () => Promise<Collected>;
  /** Drop the collect cache so a change-triggered send recomputes. */
  invalidate?: () => void;
  coalesceMs?: number;
  pingMs?: number;
  maxPerIp?: number;
}

export interface WidgetEventHub {
  /** Register a stream; null when the IP is at its connection cap. */
  subscribe(ip: string, send: SseSend): (() => void) | null;
  /** A relevant change happened (coalesced). */
  notify(): void;
  size(): number;
}

export function createWidgetEventHub(options: WidgetEventHubOptions): WidgetEventHub {
  const coalesceMs = options.coalesceMs ?? EVENTS_COALESCE_MS;
  const pingMs = options.pingMs ?? EVENTS_PING_MS;
  const maxPerIp = options.maxPerIp ?? EVENTS_MAX_PER_IP;

  const subs = new Map<number, { ip: string; send: SseSend; lastKey: string | null }>();
  const perIp = new Map<string, number>();
  let nextId = 1;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let flushing = false;
  let dirty = false;

  const snapshot = async (): Promise<WidgetSummary | null> => {
    try {
      const result = await options.collect();
      return result.ok ? toPublicSummary(result.summary) : null;
    } catch {
      return null;
    }
  };

  const sendTo = (id: number, event: "state" | "ping", data: unknown) => {
    const sub = subs.get(id);
    if (!sub) return;
    if (event === "state") {
      // Same content as this subscriber already has → nothing changed for it.
      const key = stateKey(data as WidgetSummary);
      if (key === sub.lastKey) return;
      sub.lastKey = key;
    }
    try {
      sub.send(event, data);
    } catch {
      // Writer died; the stream's own cleanup unsubscribes it.
    }
  };

  const flush = async () => {
    flushTimer = null;
    if (subs.size === 0) return;
    flushing = true;
    dirty = false;
    options.invalidate?.();
    const state = await snapshot();
    flushing = false;
    // Gateway down → nothing new to say; the app keeps its last state (pings continue).
    if (state) for (const id of [...subs.keys()]) sendTo(id, "state", state);
    if (dirty) schedule();
  };

  function schedule() {
    if (flushTimer !== null || subs.size === 0) return;
    if (flushing) {
      dirty = true;
      return;
    }
    flushTimer = setTimeout(() => void flush(), coalesceMs);
  }

  const stopTimersIfIdle = () => {
    if (subs.size > 0) return;
    if (flushTimer !== null) clearTimeout(flushTimer);
    if (pingTimer !== null) clearInterval(pingTimer);
    flushTimer = null;
    pingTimer = null;
    dirty = false;
  };

  return {
    subscribe(ip, send) {
      const count = perIp.get(ip) ?? 0;
      if (count >= maxPerIp) return null;
      perIp.set(ip, count + 1);
      const id = nextId++;
      subs.set(id, { ip, send, lastKey: null });
      pingTimer ??= setInterval(() => {
        for (const subId of [...subs.keys()]) sendTo(subId, "ping", {});
      }, pingMs);
      // Immediate state for this subscriber only.
      void snapshot().then((state) => {
        if (state) sendTo(id, "state", state);
      });

      let done = false;
      return () => {
        if (done) return;
        done = true;
        subs.delete(id);
        const left = (perIp.get(ip) ?? 1) - 1;
        if (left <= 0) perIp.delete(ip);
        else perIp.set(ip, left);
        stopTimersIfIdle();
      };
    },
    notify() {
      if (subs.size === 0) return;
      if (flushing) {
        dirty = true;
        return;
      }
      schedule();
    },
    size: () => subs.size,
  };
}

/** Snapshot identity without its timestamp. */
function stateKey(state: WidgetSummary): string {
  return JSON.stringify({ ...state, generated_at: null });
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Accel-Buffering": "no",
};

/** One SSE frame. JSON data never contains a raw newline. */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function handleWidgetEvents(
  request: Request,
  deps: { readToken: () => Promise<string | null>; hub: WidgetEventHub }
): Promise<Response> {
  const expected = await deps.readToken();
  if (!bearerMatches(request.headers.get("authorization"), expected)) {
    return Response.json({ ok: false, reason: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let unsubscribe: (() => void) | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    request.signal.removeEventListener("abort", cleanup);
    try {
      controller?.close();
    } catch {
      // Already closed / errored.
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cleanup();
    },
  });

  unsubscribe = deps.hub.subscribe(clientIp(request.headers), (event, data) => {
    if (closed || !controller) return;
    try {
      controller.enqueue(encoder.encode(sseFrame(event, data)));
    } catch {
      cleanup();
    }
  });
  if (!unsubscribe) {
    closed = true;
    return Response.json(
      { ok: false, reason: "too_many_connections" },
      { status: 429, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (request.signal.aborted) cleanup();
  else request.signal.addEventListener("abort", cleanup);

  return new Response(stream, { headers: SSE_HEADERS });
}
