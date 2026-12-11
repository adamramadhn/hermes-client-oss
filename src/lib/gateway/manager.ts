/**
 * SERVER-ONLY: the single JSON-RPC WebSocket to the gateway's /api/ws,
 * relaying `event` notifications to SSE subscribers. See ./server.ts.
 */
import type { GatewayEvent } from "@/lib/gateway/types";
import { gatewayConfig, globalStore, mintWsTicket, refreshDiscoveredBase } from "@/lib/gateway/http";

/* ------------------------------------------------------------------ */
/* JSON-RPC WebSocket manager                                          */
/* ------------------------------------------------------------------ */

type PendingEntry = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type EventSubscriber = (event: GatewayEvent) => void;
type StateSubscriber = (connected: boolean) => void;

const HEARTBEAT_INTERVAL_MS = 20_000;
const HEARTBEAT_DEADLINE_MS = 45_000;
const MAX_BACKOFF_MS = 15_000;

class GatewayManager {
  private ws: WebSocket | null = null;
  private stateName: "closed" | "connecting" | "open" = "closed";
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatDeadline: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<string, PendingEntry>();
  private nextId = 1;
  private eventSubs = new Set<EventSubscriber>();
  private stateSubs = new Set<StateSubscriber>();
  /** Sessions this socket has attached (session.resume). Cleared on every drop. */
  private attached = new Set<string>();
  /** In-flight attach promises, so concurrent callers share one resume. */
  private attaching = new Map<string, Promise<boolean>>();

  get connected(): boolean {
    return this.stateName === "open";
  }

  subscribeToEvents(sub: EventSubscriber): () => void {
    this.eventSubs.add(sub);
    return () => this.eventSubs.delete(sub);
  }

  subscribeToState(sub: StateSubscriber): () => void {
    this.stateSubs.add(sub);
    sub(this.stateName === "open");
    return () => this.stateSubs.delete(sub);
  }

  /** Kick the connection when someone needs it; never throws. */
  ensureConnected(): void {
    if (this.stateName !== "closed") return;
    void this.connect();
  }

  private setState(next: "closed" | "connecting" | "open") {
    this.stateName = next;
    const connected = next === "open";
    for (const sub of this.stateSubs) {
      try {
        sub(connected);
      } catch {
        // Subscriber errors must not break the manager.
      }
    }
  }

  private async connect(): Promise<void> {
    const { token, hasToken } = gatewayConfig();
    if (!hasToken) {
      // No credential configured — stay closed; REST routes will report 401
      // and the UI falls back to mock mode.
      this.setState("closed");
      return;
    }

    this.setState("connecting");
    // Loopback mode accepts `?token=`; gated mode needs a minted ticket.
    // Try token first; a 4401 close flips dialWithTicket for the next attempt.
    this.dialWithTicket = false;
    const base = await this.resolveSocketBase();
    if (!base) {
      this.setState("closed");
      return;
    }
    const url = `${base.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(token)}`;
    await this.openSocket(url);
  }

  private dialWithTicket = false;

  /** Gateway base for the next dial: env/default, with discovery fallback. */
  private async resolveSocketBase(): Promise<string | null> {
    const { base, hasToken } = gatewayConfig();
    if (!hasToken) return null;
    if (globalStore.__hermesDiscoveredBase) return globalStore.__hermesDiscoveredBase;
    // Probe the configured base once; on connect failure discover.
    try {
      const response = await fetch(`${base}/api/status`, {
        cache: "no-store",
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) return base;
    } catch {
      // Fall through to discovery.
    }
    return (await refreshDiscoveredBase()) ?? base;
  }

  private async openSocket(url: string) {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.setState("open");
      this.startHeartbeat();
    };

    socket.onmessage = (message) => {
      this.touchHeartbeat();
      const text = typeof message.data === "string" ? message.data : null;
      if (!text) return;
      this.handleFrame(text);
    };

    socket.onclose = () => {
      const tokenFailed = this.dialWithTicket === false && this.stateName === "connecting";
      this.teardownSocket();
      if (tokenFailed && gatewayConfig().hasToken) {
        // `?token=` refused — retry once with a minted `?ticket=` (gated mode).
        this.dialWithTicket = true;
        void this.connectWithTicket();
        return;
      }
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose fires after onerror; nothing else to do here.
    };
  }

  private async connectWithTicket() {
    const base = await this.resolveSocketBase();
    if (!base) {
      this.scheduleReconnect();
      return;
    }
    const minted = await mintWsTicket();
    if (!minted.ok) {
      this.scheduleReconnect();
      return;
    }
    this.openSocket(`${base.replace(/^http/, "ws")}/api/ws?ticket=${encodeURIComponent(minted.ticket)}`);
  }

  private teardownSocket() {
    this.stopHeartbeat();
    this.ws = null;
    this.setState("closed");
    // An attach belongs to the socket that made it; a new socket must re-attach.
    this.attached.clear();
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("gateway connection closed"));
    }
    this.pending.clear();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || !gatewayConfig().hasToken) return;
    const delay = backoffDelay(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // A restart may have moved the port: forget the cached base.
      globalStore.__hermesDiscoveredBase = null;
      if (this.stateName === "closed") void this.connect();
    }, delay);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.stateName !== "open") return;
      this.sendRaw(JSON.stringify({ jsonrpc: "2.0", id: `hb-${Date.now()}`, method: "gateway.ping", params: {} }));
    }, HEARTBEAT_INTERVAL_MS);
    this.touchHeartbeat();
  }

  private touchHeartbeat() {
    if (this.heartbeatDeadline) clearTimeout(this.heartbeatDeadline);
    this.heartbeatDeadline = setTimeout(() => {
      // Silent socket — force a close so onclose/reconnect kicks in.
      try {
        this.ws?.close();
      } catch {
        // Already closing.
      }
    }, HEARTBEAT_DEADLINE_MS);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.heartbeatDeadline) clearTimeout(this.heartbeatDeadline);
    this.heartbeatTimer = null;
    this.heartbeatDeadline = null;
  }

  private handleFrame(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    // Server events: notifications with method === "event".
    if (frame.method === "event" && frame.params && typeof frame.params === "object") {
      const event = frame.params as GatewayEvent;
      for (const sub of this.eventSubs) {
        try {
          sub(event);
        } catch {
          // Subscriber errors must not break the manager.
        }
      }
      return;
    }

    // Replies carry our ids.
    const id = frame.id;
    if (id !== undefined && id !== null) {
      const entry = this.pending.get(String(id));
      if (!entry) return;
      this.pending.delete(String(id));
      clearTimeout(entry.timer);
      if (frame.error) {
        const err = frame.error as { message?: string; data?: Record<string, unknown> };
        const error = new Error(err?.message ?? "gateway RPC error") as Error & {
          gwStatus: string;
          gwData?: Record<string, unknown>;
        };
        error.gwStatus = "refused";
        // Refusal data: {reason, field?, detail?, revision?, execution_generation?}.
        if (err?.data && typeof err.data === "object") error.gwData = err.data;
        entry.reject(error);
      } else {
        entry.resolve(frame.result);
      }
    }
  }

  private sendRaw(text: string): void {
    try {
      this.ws?.send(text);
    } catch {
      // Socket died mid-send; onclose handles reconnect.
    }
  }

  /**
   * Attach (subscribe) this socket to a session so its events fan out here, and
   * learn the current execution generation. `session.resume` is the attach verb;
   * `prompt.submit` is refused outright by a socket that has not attached.
   */
  async resumeSession(sessionId: string): Promise<boolean> {
    if (this.attached.has(sessionId)) return true;
    const inflight = this.attaching.get(sessionId);
    if (inflight) return inflight;

    const task = (async () => {
      try {
        await this.rpc(
          "session.resume",
          { session_id: sessionId, omit_messages: true },
          20_000
        );
        this.attached.add(sessionId);
        return true;
      } catch {
        // Attach is best-effort: a read-only or unknown session still renders its
        // REST transcript, and the submit path reports its own refusal.
        return false;
      } finally {
        this.attaching.delete(sessionId);
      }
    })();

    this.attaching.set(sessionId, task);
    return task;
  }

  /**
   * JSON-RPC call over the manager socket. Resolves with the RPC result or
   * rejects with an Error whose `gwStatus` names the failure class.
   */
  async rpc(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    if (!gatewayConfig().hasToken) {
      throw gatewayError("unconfigured", "GATEWAY_TOKEN not configured");
    }
    if (this.stateName !== "open") {
      this.ensureConnected();
      const opened = await this.waitUntilOpen(8000);
      if (!opened) throw gatewayError("disconnected", "gateway not connected");
    }

    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(gatewayError("timeout", `${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendRaw(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  /**
   * `session.resume` that also returns the row's current `revision` (needed by
   * `session.mutate`'s `expected_revision` fence). Marks the session attached.
   */
  async resumeForFences(
    sessionId: string
  ): Promise<{ revision: number | null; generation: number | null }> {
    const result = (await this.rpc(
      "session.resume",
      { session_id: sessionId, omit_messages: true },
      20_000
    )) as { revision?: unknown; execution_generation?: unknown } | null;
    this.attached.add(sessionId);
    return {
      revision: typeof result?.revision === "number" ? result.revision : null,
      generation: typeof result?.execution_generation === "number" ? result.execution_generation : null,
    };
  }

  /** True when this socket has attached `sessionId` (events fan out here). */
  isAttached(sessionId: string): boolean {
    return this.attached.has(sessionId);
  }

  /** Forget a session (after delete): it no longer exists on the gateway. */
  forget(sessionId: string): void {
    this.attached.delete(sessionId);
  }

  private waitUntilOpen(timeoutMs: number): Promise<boolean> {
    if (this.stateName === "open") return Promise.resolve(true);
    return new Promise((resolve) => {
      const off = this.subscribeToState((connected) => {
        if (connected) {
          off();
          clearTimeout(timer);
          resolve(true);
        }
      });
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
    });
  }
}

function gatewayError(kind: string, message: string): Error & { gwStatus: string } {
  const error = new Error(message) as Error & { gwStatus: string };
  error.gwStatus = kind;
  return error;
}

/* Singleton that survives Next dev HMR via globalThis. */
export function getGatewayManager(): GatewayManager {
  globalStore.__hermesGatewayManager ??= new GatewayManager();
  return globalStore.__hermesGatewayManager as GatewayManager;
}

declare global {
  var __hermesGatewayManager: GatewayManager | undefined;
}
/** Exponential reconnect delay (1s, 2s, 4s… capped) with ±20% jitter so
 * several app instances don't hammer a restarting gateway in lockstep. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
  return Math.round(base * (0.8 + random() * 0.4));
}
