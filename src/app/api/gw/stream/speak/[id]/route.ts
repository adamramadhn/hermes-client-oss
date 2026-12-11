import { NextRequest, NextResponse } from "next/server";

import { getSpeakStreamRelay, TERMINAL_FRAME_TYPES } from "@/lib/voice/speak-stream-relay";

/**
 * GET /api/gw/stream/speak/<id> — SSE bridge for one streamed reply. Emits:
 *   event: start     data: {"sample_rate":N,"channels":1}
 *   event: chunk     data: {"audio":"<base64 PCM int16 mono>"}
 *   event: end | fallback | error | closed   (terminal — stream closes after)
 * `: hb` comments every 15 s keep proxies idle. Under /api/gw/stream so the
 * nginx location without proxy buffering applies (same as the chat SSE).
 * Client abort closes the subscription AND the gateway socket (barge-in).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const relay = getSpeakStreamRelay();
  const session = relay.claim(id);
  if (!session) {
    return new NextResponse("unknown speak-stream session", { status: 404 });
  }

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

      const off = session.subscribe((frame) => {
        send(frame.type, frame);
        if (TERMINAL_FRAME_TYPES.has(frame.type)) cleanup();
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
        off();
        relay.close(id); // barge-in + cleanup when the SSE goes away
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

  return new NextResponse(stream, {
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
