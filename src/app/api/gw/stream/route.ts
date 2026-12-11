import { NextRequest } from "next/server";

import { sanitizeGatewayEvent } from "@/lib/gateway/safe-event";
import { getGatewayManager } from "@/lib/gateway/server";
import type { GwEvent } from "@/lib/gateway/types";

/**
 * GET /api/gw/stream?session=<id> — SSE bridge over the manager's gateway
 * WebSocket. Emits:
 *   event: state    data: {"connected":boolean}
 *   event: gw-event data: <GatewayEvent>   (filtered to ?session when given;
 *                                           error fields sanitized, lib/gateway/safe-event.ts)
 *   `: hb` comments every 15s to keep proxies idle.
 * Client abort closes the subscription; the manager socket is shared.
 */
export async function GET(request: NextRequest) {
  const session = request.nextUrl.searchParams.get("session") ?? undefined;
  const manager = getGatewayManager();
  manager.ensureConnected();
  // Subscribe this connection to the session so the gateway broadcasts its
  // message events here (without it the SSE stream only sees gateway.ready).
  if (session) void manager.resumeSession(session).catch(() => {});

  const encoder = new TextEncoder();
  let cleanup: () => void = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };

      send("state", { kind: "state", connected: manager.connected } satisfies GwEvent);

      // Attach so this session's events fan out to our shared manager socket
      // (message.delta, session.info queue cards, approval.request, …). The
      // fresh state frame lets clients re-pull pending approvals on attach.
      if (session) {
        void manager.resumeSession(session).then((attached) => {
          if (attached) {
            send("state", { kind: "state", connected: manager.connected } satisfies GwEvent);
          }
        });
      }

      const offEvents = manager.subscribeToEvents((event) => {
        if (session && event.session_id && event.session_id !== session) return;
        send("gw-event", { kind: "event", event: sanitizeGatewayEvent(event) } satisfies GwEvent);
      });
      const offState = manager.subscribeToState((connected) => {
        send("state", { kind: "state", connected } satisfies GwEvent);
      });
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": hb\n\n"));
        } catch {
          closed = true;
        }
      }, 15_000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        offEvents();
        offState();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
      request.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
