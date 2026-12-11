import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GatewayEvent } from "@/lib/gateway/types";

type EventSub = (event: GatewayEvent) => void;

const fake = vi.hoisted(() => ({
  eventSubs: new Set<(event: unknown) => void>(),
}));

vi.mock("@/lib/gateway/server", () => ({
  getGatewayManager: () => ({
    connected: true,
    ensureConnected: () => {},
    resumeSession: async () => false,
    subscribeToEvents: (sub: (event: unknown) => void) => {
      fake.eventSubs.add(sub);
      return () => fake.eventSubs.delete(sub);
    },
    subscribeToState: () => () => {},
  }),
}));

import { GET } from "@/app/api/gw/stream/route";

const LEAK = /127\.0\.0\.1|51763|http:\/\/|\/root\/|\/opt\/|\n\s+at |Traceback/;

function emit(event: GatewayEvent) {
  for (const sub of fake.eventSubs) (sub as EventSub)(event);
}

/** Buka SSE, kirim event, baca frame sampai `gw-event` pertama. */
async function firstGwEvent(event: GatewayEvent): Promise<{ raw: string; data: unknown }> {
  const abort = new AbortController();
  const response = await GET(new NextRequest("http://pwa.test/api/gw/stream?session=s1", { signal: abort.signal }));
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  emit(event);
  let text = "";
  try {
    while (!text.includes("event: gw-event")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
  } finally {
    abort.abort();
    await reader.cancel().catch(() => {});
  }
  const frame = text.split("\n\n").find((block) => block.startsWith("event: gw-event"))!;
  return { raw: frame, data: JSON.parse(frame.split("\ndata: ")[1]) };
}

beforeEach(() => {
  fake.eventSubs.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("GET /api/gw/stream — galat event gateway disaring", () => {
  it("message.complete error (URL internal, path, stack) tidak sampai ke klien; bentuk event tetap", async () => {
    const { raw, data } = await firstGwEvent({
      type: "message.complete",
      session_id: "s1",
      payload: {
        status: "error",
        text: "",
        error: "LLM call failed: http://127.0.0.1:51763/x\n    at run (/root/.hermes/agent.js:1:2)",
        failure_reason: "Traceback (most recent call last):\n  File \"/opt/hermes/a.py\", line 3\nConnectionError: /root/sock gone",
      },
    });
    expect(raw).not.toMatch(LEAK);
    expect(data).toEqual({
      kind: "event",
      event: {
        type: "message.complete",
        session_id: "s1",
        payload: {
          status: "error",
          text: "",
          error: "LLM call failed: [alamat disembunyikan]",
          failure_reason: "ConnectionError: [path disembunyikan] gone",
        },
      },
    });
  });

  it("event non-galat diteruskan utuh", async () => {
    const event = { type: "message.delta", session_id: "s1", payload: { text: "halo /root/x" } };
    const { data } = await firstGwEvent(event);
    expect(data).toEqual({ kind: "event", event });
  });
});
