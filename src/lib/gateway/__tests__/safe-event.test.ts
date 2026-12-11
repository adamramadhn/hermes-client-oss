import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sanitizeGatewayEvent } from "@/lib/gateway/safe-event";
import type { GatewayEvent } from "@/lib/gateway/types";

const TOKEN = "gw-tok-RAHASIA-0123456789abcdef";
const LEAK = /127\.0\.0\.1|51763|http:|\/root\/|\/opt\/|\bat \w|Traceback|RAHASIA/;
const RAW_ERROR = [
  "provider failed: http://127.0.0.1:51763/x refused (token " + TOKEN + ")",
  "    at callProvider (/root/.hermes/agent/run.js:10:5)",
  "    at async Turn.run (/opt/hermes/turn.js:3:1)",
].join("\n");

beforeEach(() => {
  vi.stubEnv("GATEWAY_TOKEN", TOKEN);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sanitizeGatewayEvent", () => {
  it("message.complete: error/failure_reason/warning tersaring, bentuk tetap", () => {
    const event: GatewayEvent = {
      type: "message.complete",
      session_id: "s1",
      seq: 7,
      payload: {
        text: "balasan",
        status: "error",
        error: RAW_ERROR,
        failure_reason: "Traceback (most recent call last):\n  File \"/root/x.py\", line 1\nOSError: /var/lib/hermes/db locked",
        warning: "fallback ke localhost:4999",
        usage: { input_tokens: 1 },
      },
    };
    const out = sanitizeGatewayEvent(event);
    const payload = out.payload as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toMatch(LEAK);
    expect(payload.error).toBe("provider failed: [alamat disembunyikan] refused (token [disembunyikan])");
    expect(payload.failure_reason).toBe("OSError: [path disembunyikan] locked");
    expect(payload.warning).toBe("fallback ke [alamat disembunyikan]");
    expect(out).toMatchObject({ type: "message.complete", session_id: "s1", seq: 7 });
    expect(payload).toMatchObject({ text: "balasan", status: "error", usage: { input_tokens: 1 } });
    // Objek asli manager tidak dimutasi (dibagi ke pelanggan lain).
    expect((event.payload as Record<string, unknown>).error).toBe(RAW_ERROR);
    // Disaring & dicatat sekali per objek event.
    expect(sanitizeGatewayEvent(event)).toBe(out);
    expect(console.error).toHaveBeenCalledTimes(3);
    for (const call of vi.mocked(console.error).mock.calls) expect(String(call[1])).not.toContain(TOKEN);
  });

  it("event bertipe error / *.error disaring", () => {
    const out = sanitizeGatewayEvent({ type: "turn.error", payload: { message: RAW_ERROR, code: 500 } });
    expect(JSON.stringify(out)).not.toMatch(LEAK);
    expect(out.payload).toMatchObject({ code: 500, message: expect.stringContaining("provider failed") });
  });

  it("event normal & galat yang sudah bersih dikembalikan apa adanya", () => {
    const delta: GatewayEvent = { type: "message.delta", payload: { text: "lihat http://127.0.0.1:3000 di /root/app" } };
    expect(sanitizeGatewayEvent(delta)).toBe(delta);
    const clean: GatewayEvent = { type: "message.complete", payload: { status: "error", error: "rate limited", failure_reason: null } };
    expect(sanitizeGatewayEvent(clean)).toBe(clean);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("message.complete status error: baris Details di text/rendered tersaring, sisanya tetap", () => {
    const text = [
      "Model request failed. Your message was not answered.",
      "Details: Connection error http://127.0.0.1:4999/v1/chat/completions (/root/.hermes/x.py)",
      "Pick another model with /model",
    ].join("\n");
    const event: GatewayEvent = {
      type: "message.complete",
      session_id: "s1",
      seq: 9,
      payload: { text, rendered: text, status: "error" },
    } as GatewayEvent;
    const out = sanitizeGatewayEvent(event).payload as Record<string, string>;
    for (const f of ["text", "rendered"]) {
      expect(out[f]).not.toMatch(LEAK);
      expect(out[f]).not.toContain("4999");
      expect(out[f]).toContain("Details: Connection error");
      expect(out[f]).toContain("Pick another model with /model");
      expect(out[f].split("\n")).toHaveLength(3);
    }
  });

  it("message.complete status complete: text tidak disentuh walau memuat 'Details:'", () => {
    const text = "Details: lihat http://127.0.0.1:4999/v1";
    const event = { type: "message.complete", session_id: "s1", seq: 1, payload: { text, status: "complete" } } as GatewayEvent;
    expect(sanitizeGatewayEvent(event)).toBe(event);
  });

  it("medan galat bukan string diganti string tersaring", () => {
    const event = {
      type: "error",
      session_id: "s1",
      seq: 2,
      payload: { message: { detail: "http://127.0.0.1:51763/x" }, error: ["/root/a/b"] },
    } as unknown as GatewayEvent;
    const out = sanitizeGatewayEvent(event).payload as Record<string, unknown>;
    expect(typeof out.message).toBe("string");
    expect(typeof out.error).toBe("string");
    expect(JSON.stringify(out)).not.toMatch(LEAK);
  });
});

