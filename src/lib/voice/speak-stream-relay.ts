/**
 * SERVER-ONLY relay for the gateway's streaming TTS socket
 * (`WS /api/audio/speak-stream`, hermes_cli/web_routers/audio.py).
 *
 * The browser never dials the gateway directly. One streamed reply works like
 * this:
 *
 *   1. POST /api/gw/audio/speak-stream        → opens a gateway socket, `{id}`.
 *   2. GET  /api/gw/stream/speak/<id>         → SSE fan-out of gateway frames:
 *      start (sample_rate), chunk (base64 PCM int16 mono), end, fallback,
 *      error, closed. Lives under /api/gw/stream so nginx's no-buffering
 *      location applies (same as the chat SSE relay).
 *   3. POST /api/gw/audio/speak-stream/<id>/{text,done,stop} → forwarded to
 *      the gateway socket verbatim.
 *
 * Credential ladder mirrors ../gateway/manager.ts: loopback `?token=` first;
 * on a 4401 close a one-use ticket is minted — `POST /api/webapp/socket-ticket
 * ?socket=speak-stream`, then `POST /api/auth/ws-ticket` (an unnamed ticket
 * opens any socket except OWN_TICKET_SOCKETS, and speak-stream is not one).
 *
 * Session map: random UUID ids (unguessable), TTL cleanup for sessions nobody
 * claimed, and abort ({"stop":true} = barge-in) when the SSE closes.
 */

import { gatewayConfig, globalStore, mintWsTicket, refreshDiscoveredBase } from "@/lib/gateway/http";
import { redactGatewayToken, safeGatewayReason } from "@/lib/gateway/safe-reason";

/** Frames the gateway sends, normalized for the SSE bridge. */
export type SpeakStreamFrame =
  | { type: "start"; sample_rate: number; channels: number }
  | { type: "chunk"; audio: string }
  | { type: "end" }
  | { type: "fallback" }
  | { type: "error"; message: string }
  | { type: "closed"; code: number };

export const TERMINAL_FRAME_TYPES: ReadonlySet<string> = new Set(["end", "fallback", "error", "closed"]);

type FrameSubscriber = (frame: SpeakStreamFrame) => void;

/* A session nobody claimed (SSE never opened) dies here. */
const CLAIM_TTL_MS = 20_000;
/* A finished session lingers briefly so a racing SSE reconnect replays its terminal frame. */
const TERMINAL_TTL_MS = 5_000;
const MAX_SESSIONS = 8;
const MAX_FRAME_TEXT = 8_000;
const MAX_SESSION_TEXT = 60_000;
const SWEEP_INTERVAL_MS = 5_000;
/** Gateway frames buffered until the browser's SSE subscribes (dial + first sentences). */
const REPLAY_BUFFER_MAX = 512;

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

async function toBase64(data: unknown): Promise<string> {
  try {
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      return Buffer.from(await data.arrayBuffer()).toString("base64");
    }
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString("base64");
    if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
    }
  } catch {
    // Undecodable binary — dropped; the client falls back on a silent gap.
  }
  return "";
}

/** Gateway base for the socket dial: env/default, with the discovery fallback. */
async function resolveRelayBase(): Promise<string | null> {
  const { base, hasToken } = gatewayConfig();
  if (!hasToken) return null;
  if (globalStore.__hermesDiscoveredBase) return globalStore.__hermesDiscoveredBase;
  try {
    const response = await fetch(`${base}/api/status`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (response.ok) return base;
  } catch {
    // Fall through to discovery.
  }
  return (await refreshDiscoveredBase()) ?? base;
}

export type ForwardResult = "ok" | "unknown" | "rejected";

export class SpeakStreamSession {
  readonly id = crypto.randomUUID();

  private state: "dialing" | "open" | "closed" = "dialing";
  private ws: WebSocket | null = null;
  /** 0 = `?token=`, 1 = socket-ticket, 2 = auth ws-ticket (manager.ts ladder). */
  private credentialStep = 0;
  /** Client frames buffered until the socket opens (client may POST text immediately). */
  private pending: string[] = [];
  /** Gateway frames buffered until the browser's SSE subscribes. */
  private replay: SpeakStreamFrame[] = [];
  private replayed = false;
  private subscribers = new Set<FrameSubscriber>();
  private terminalFrame: SpeakStreamFrame | null = null;
  private sentChars = 0;
  private lastActivity = Date.now();
  private closedAt = 0;

  /** True when the sweeper should remove this session. */
  get expired(): boolean {
    const now = Date.now();
    if (this.state === "closed" && now - this.closedAt > TERMINAL_TTL_MS) return true;
    if (this.subscribers.size === 0 && now - this.lastActivity > CLAIM_TTL_MS) return true;
    return now - this.createdAt > 600_000;
  }

  private readonly createdAt = Date.now();

  /**
   * Subscribe an SSE bridge. The first subscriber gets the buffered frames
   * replayed (a warm gateway may speak before the browser's SSE opened);
   * later subscribers (racing reconnect after a terminal frame) get just the
   * terminal frame so they close cleanly.
   */
  subscribe(sub: FrameSubscriber): () => void {
    this.subscribers.add(sub);
    this.lastActivity = Date.now();
    if (!this.replayed) {
      this.replayed = true;
      for (const frame of this.replay) sub(frame);
    } else if (this.terminalFrame) {
      sub(this.terminalFrame);
    }
    return () => {
      this.subscribers.delete(sub);
    };
  }

  /** Forward one client frame (text / done / stop) to the gateway socket. */
  forward(frame: { text?: string; done?: boolean; stop?: boolean }): ForwardResult {
    if (this.state === "closed" || this.terminalFrame) return "rejected";
    this.lastActivity = Date.now();
    if (typeof frame.text === "string") {
      if (!frame.text) return "ok"; // nothing to say is not an error
      this.sentChars += frame.text.length;
      if (this.sentChars > MAX_SESSION_TEXT) return "rejected";
      frame = { ...frame, text: frame.text.slice(0, MAX_FRAME_TEXT) };
    }
    const payload = JSON.stringify(frame);
    if (this.state === "open" && this.ws?.readyState === WebSocket.OPEN) {
      this.send(payload);
    } else if (this.state === "dialing" && this.pending.length < 64) {
      this.pending.push(payload);
    } else {
      return "rejected";
    }
    return "ok";
  }

  /** SSE closed mid-reply: barge-in server-side and tear the session down. */
  abort(): void {
    if (this.terminalFrame) return;
    this.terminalFrame = { type: "closed", code: 0 };
    this.forwardToGateway({ stop: true });
    this.closeSocket();
    this.state = "closed";
    this.closedAt = Date.now();
  }

  /** Hard kill (sweeper): close the socket — a disconnect is a barge-in too. */
  dispose(): void {
    this.terminalFrame ??= { type: "closed", code: 0 };
    this.closeSocket();
    this.state = "closed";
    this.closedAt = Date.now();
  }

  get lastTerminal(): SpeakStreamFrame | null {
    return this.terminalFrame;
  }

  /** Dial the gateway socket; never throws. */
  start(): void {
    void this.dial();
  }

  private async dial(): Promise<void> {
    const { token, hasToken } = gatewayConfig();
    if (!hasToken) {
      this.fail("GATEWAY_TOKEN tidak dikonfigurasi");
      return;
    }
    const base = await resolveRelayBase();
    if (!base) {
      this.fail("gateway tidak terjangkau");
      return;
    }
    const wsBase = `${base.replace(/^http/, "ws")}/api/audio/speak-stream`;
    if (this.credentialStep === 1) {
      const url = await this.urlWithSocketTicket(base);
      if (url) {
        this.openSocket(url);
        return;
      }
      this.credentialStep = 2; // socket-ticket unavailable → try the auth ticket
    }
    if (this.credentialStep === 2) {
      const minted = await mintWsTicket();
      if (!minted.ok) {
        this.fail("gateway menolak semua kredensial speak-stream");
        return;
      }
      this.openSocket(`${wsBase}?ticket=${encodeURIComponent(minted.ticket)}`);
      return;
    }
    this.openSocket(`${wsBase}?token=${encodeURIComponent(token)}`);
  }

  /**
   * One-use ticket minted for THIS socket (`POST /api/webapp/socket-ticket
   * ?socket=speak-stream`). Works with the session token on a loopback bind;
   * behind the sign-in gate it needs a browser login, and the ladder falls
   * through to `/api/auth/ws-ticket`.
   */
  private async urlWithSocketTicket(base: string): Promise<string | null> {
    const { token } = gatewayConfig();
    try {
      const response = await fetch(`${base}/api/webapp/socket-ticket?socket=speak-stream`, {
        method: "POST",
        headers: {
          ...(token ? { "X-Hermes-Session-Token": token, Authorization: `Bearer ${token}` } : {}),
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { ticket?: string };
      if (!data.ticket) return null; // never log or expose the ticket value
      return `${base.replace(/^http/, "ws")}/api/audio/speak-stream?ticket=${encodeURIComponent(data.ticket)}`;
    } catch {
      return null;
    }
  }

  private openSocket(url: string): void {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.fail("dial socket gagal");
      return;
    }
    this.ws = socket;
    socket.onopen = () => {
      if (this.ws !== socket) return; // superseded by a credential retry
      this.state = "open";
      const pending = this.pending;
      this.pending = [];
      for (const frame of pending) {
        if (this.terminalFrame) break;
        this.send(frame);
      }
    };
    socket.onmessage = (event: MessageEvent) => {
      void this.onGatewayMessage(event.data);
    };
    socket.onclose = (event: CloseEvent) => {
      if (this.ws !== socket) return;
      this.ws = null;
      const authRefused = this.state === "dialing" && event.code === 4401;
      this.state = "closed";
      this.closedAt = Date.now();
      if (authRefused && this.credentialStep < 2) {
        // `?token=` (or the previous ticket) refused — step up the ladder.
        this.credentialStep += 1;
        void this.dial();
        return;
      }
      if (!this.terminalFrame) {
        // Died mid-reply without a terminal frame: the client falls back.
        this.publish({ type: "closed", code: event.code });
      }
    };
    socket.onerror = () => {
      // onclose always follows; nothing else to do here.
    };
  }

  private async onGatewayMessage(data: unknown): Promise<void> {
    this.lastActivity = Date.now();
    if (typeof data === "string") {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      switch (frame.type) {
        case "start":
          this.publish({
            type: "start",
            sample_rate: numberOr(frame.sample_rate, 24_000),
            channels: numberOr(frame.channels, 1),
          });
          break;
        case "end":
          this.terminate({ type: "end" });
          break;
        case "fallback":
          // Sentence synthesis produced no audio: the client falls back to the
          // batch POST path for the text it has not heard yet.
          this.terminate({ type: "fallback" });
          break;
        case "error": {
          // Pesan gateway bisa memuat URL/host:port/path/stack — klien hanya
          // menerima versi tersaring; teks mentah cukup di log server.
          const raw = typeof frame.message === "string" ? frame.message : "";
          const message = safeGatewayReason(raw);
          if (raw && message !== raw) {
            console.error("[speak-stream] gateway error:", redactGatewayToken(raw).slice(0, 2000));
          }
          this.terminate({ type: "error", message });
          break;
        }
        default:
          break; // unknown frame types are ignored, never fatal
      }
      return;
    }
    const audio = await toBase64(data);
    if (audio) this.publish({ type: "chunk", audio });
  }

  private forwardToGateway(frame: { stop?: boolean }): void {
    if (this.state !== "open" || this.ws?.readyState !== WebSocket.OPEN) return;
    this.send(JSON.stringify(frame));
  }

  private send(payload: string): void {
    try {
      this.ws?.send(payload);
    } catch {
      // Socket died mid-send; onclose handles the fallout.
    }
  }

  private publish(frame: SpeakStreamFrame): void {
    if (TERMINAL_FRAME_TYPES.has(frame.type)) {
      this.terminalFrame ??= frame;
    }
    if (this.replay.length < REPLAY_BUFFER_MAX) this.replay.push(frame);
    for (const sub of this.subscribers) {
      try {
        sub(frame);
      } catch {
        // A broken SSE bridge must not poison the session.
      }
    }
  }

  private terminate(frame: SpeakStreamFrame): void {
    this.terminalFrame ??= frame;
    this.publish(frame);
    this.closeSocket();
    this.state = "closed";
    this.closedAt = Date.now();
  }

  private fail(message: string): void {
    this.terminate({ type: "error", message });
  }

  private closeSocket(): void {
    const socket = this.ws;
    this.ws = null;
    this.pending = [];
    if (!socket) return;
    try {
      socket.close();
    } catch {
      // Already closing.
    }
  }
}

class SpeakStreamRelay {
  private sessions = new Map<string, SpeakStreamSession>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  open(): SpeakStreamSession | null {
    if (this.sessions.size >= MAX_SESSIONS) {
      this.sweep();
      if (this.sessions.size >= MAX_SESSIONS) return null;
    }
    const session = new SpeakStreamSession();
    this.sessions.set(session.id, session);
    session.start();
    if (!this.sweeper) this.sweeper = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    return session;
  }

  claim(id: string): SpeakStreamSession | null {
    return this.sessions.get(id) ?? null;
  }

  forward(id: string, frame: { text?: string; done?: boolean; stop?: boolean }): ForwardResult {
    const session = this.sessions.get(id);
    if (!session) return "unknown";
    return session.forward(frame);
  }

  /** SSE bridge gone: barge-in and tear down (spec: cleanup saat SSE ditutup). */
  close(id: string): void {
    this.sessions.get(id)?.abort();
  }

  private sweep(): void {
    for (const [id, session] of this.sessions) {
      if (session.expired) {
        session.dispose();
        this.sessions.delete(id);
      }
    }
    if (this.sessions.size === 0 && this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }
}

/* Singleton that survives Next dev HMR via globalThis (see gateway/manager.ts). */
const store = globalThis as typeof globalThis & { __hermesSpeakStreamRelay?: SpeakStreamRelay };

export function getSpeakStreamRelay(): SpeakStreamRelay {
  store.__hermesSpeakStreamRelay ??= new SpeakStreamRelay();
  return store.__hermesSpeakStreamRelay;
}
