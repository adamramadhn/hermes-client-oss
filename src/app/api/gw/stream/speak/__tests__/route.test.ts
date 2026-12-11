import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// discoverGatewayPort() memanggil systemctl/ss — dimatikan: tes tidak boleh menyentuh sistem.
vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, out?: string) => void) =>
    cb(new Error("dimatikan di tes")),
}));

import { GET } from "@/app/api/gw/stream/speak/[id]/route";
import { globalStore } from "@/lib/gateway/http";
import { getSpeakStreamRelay } from "@/lib/voice/speak-stream-relay";

const TOKEN = "gw-tok-RAHASIA-0123456789abcdef";
const LEAK = /127\.0\.0\.1|51763|http:\/\/|\/root\/|\/opt\/|\\n\s+at |Traceback|RAHASIA/;

/** WebSocket palsu: tes yang mengendalikan kapan gateway "bicara". */
class FakeSocket {
  static last: FakeSocket | null = null;
  static readonly OPEN = 1;
  readyState = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeSocket.last = this;
  }
  send() {}
  close() {}
}

async function untilSocket(): Promise<FakeSocket> {
  for (let i = 0; i < 50 && !FakeSocket.last; i++) await new Promise((r) => setTimeout(r, 5));
  if (!FakeSocket.last) throw new Error("socket tidak didial");
  return FakeSocket.last;
}

/** Baca SSE sampai frame terminal `error` lengkap, lalu tutup. */
async function readUntilError(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!/event: error\ndata: .*\n\n/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text;
}

beforeEach(() => {
  FakeSocket.last = null;
  globalStore.__hermesDiscoveredBase = null;
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:51763");
  vi.stubEnv("GATEWAY_TOKEN", TOKEN);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  globalStore.__hermesDiscoveredBase = null;
});

describe("GET /api/gw/stream/speak/<id> — frame error gateway disaring", () => {
  it("pesan error berisi URL internal, path, stack, token → tersaring; event tetap `error` {type,message}", async () => {
    const session = getSpeakStreamRelay().open()!;
    const socket = await untilSocket();
    socket.onopen?.();
    socket.onmessage?.({
      data: JSON.stringify({
        type: "error",
        message: `tts failed: http://127.0.0.1:51763/x token=${TOKEN}\n    at synth (/root/.hermes/tts.js:4:2)\n    at /opt/hermes/x.js:1:1`,
      }),
    });

    const response = await GET(new NextRequest(`http://pwa.test/api/gw/stream/speak/${session.id}`), {
      params: Promise.resolve({ id: session.id }),
    });
    const body = await readUntilError(response);
    expect(body).not.toMatch(LEAK);
    const frame = body.split("\n\n").find((block) => block.startsWith("event: error"))!;
    expect(JSON.parse(frame.split("\ndata: ")[1])).toEqual({
      type: "error",
      message: "tts failed: [alamat disembunyikan] token=[disembunyikan]",
    });
    // Detail mentah hanya di log server — tanpa token.
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(console.error).mock.calls[0][1])).toContain("127.0.0.1:51763");
    expect(String(vi.mocked(console.error).mock.calls[0][1])).not.toContain(TOKEN);
  });

  it("frame error tanpa pesan → 'gateway error'", async () => {
    const session = getSpeakStreamRelay().open()!;
    const socket = await untilSocket();
    socket.onmessage?.({ data: JSON.stringify({ type: "error" }) });
    const response = await GET(new NextRequest(`http://pwa.test/api/gw/stream/speak/${session.id}`), {
      params: Promise.resolve({ id: session.id }),
    });
    expect(await readUntilError(response)).toContain('event: error\ndata: {"type":"error","message":"gateway error"}');
  });
});
