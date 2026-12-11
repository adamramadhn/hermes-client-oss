import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// discoverGatewayPort() memanggil systemctl/ss — dimatikan: tes tidak boleh menyentuh sistem.
vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, out?: string) => void) =>
    cb(new Error("dimatikan di tes")),
}));

import { fetchGatewaySessions, globalStore, gwPostJson } from "@/lib/gateway/http";
import { classify } from "@/lib/gateway/mutate";
import { MAX_REASON_CHARS, safeErrorReason, safeGatewayReason } from "@/lib/gateway/safe-reason";

const X = "[alamat disembunyikan]";
const TOKEN = "gw-tok-RAHASIA-0123456789abcdef";

beforeEach(() => {
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:51763");
  vi.stubEnv("GATEWAY_TOKEN", TOKEN);
  globalStore.__hermesDiscoveredBase = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  globalStore.__hermesDiscoveredBase = null;
});

describe("safeGatewayReason", () => {
  it.each([
    ["URL gateway", "Failed to parse URL from http://127.0.0.1:51763/api/x", `Failed to parse URL from ${X}`],
    ["IPv4:port", "connect ECONNREFUSED 127.0.0.1:51763", `connect ECONNREFUSED ${X}`],
    ["IPv6", "connect ECONNREFUSED [::1]:51763", `connect ECONNREFUSED ${X}`],
    ["localhost", "localhost:51763 refused", `${X} refused`],
    ["token", `bad header Bearer ${TOKEN}`, "bad header Bearer [disembunyikan]"],
  ])("menyaring %s", (_n, masuk, keluar) => expect(safeGatewayReason(masuk)).toBe(keluar));

  it("refusal gateway biasa tidak berubah", () => {
    for (const t of ["stale_generation", "invalid_params (field: session_id)", "session is running"]) expect(safeGatewayReason(t)).toBe(t);
  });

  it("path sistem disamarkan; rute API & teks biasa tetap", () => {
    expect(safeGatewayReason("cannot open /root/.hermes/config.yaml: denied")).toBe("cannot open [path disembunyikan]: denied");
    expect(safeGatewayReason("ENOENT: no such file or directory, open '/opt/hermes/x.json'")).toBe(
      "ENOENT: no such file or directory, open '[path disembunyikan]'"
    );
    expect(safeGatewayReason("lihat ~/notes/a.md")).toBe("lihat [path disembunyikan]");
    expect(safeGatewayReason("404 on /api/sessions and a/b")).toBe("404 on /api/sessions and a/b");
  });

  it("stack trace JS & Python dibuang, pesan inti tetap", () => {
    const js = "TypeError: fetch failed\n    at node:internal/deps/undici:13510:13\n    at async gwGet (/opt/hermes-client/.next/server/chunks/1.js:2:3)";
    expect(safeGatewayReason(js)).toBe("TypeError: fetch failed");
    const py = [
      "Traceback (most recent call last):",
      '  File "/root/.hermes/hermes-agent/hermes_cli/web.py", line 88, in speak',
      "    raise RuntimeError(url)",
      "RuntimeError: tts backend http://127.0.0.1:51763/x down",
    ].join("\n");
    expect(safeGatewayReason(py)).toBe(`RuntimeError: tts backend ${X} down`);
    expect(safeGatewayReason(`Traceback (most recent call last):\n${"  frame\n".repeat(5000)}ValueError: buruk`)).toBe("ValueError: buruk");
  });

  it("bukan string / kosong → fallback; panjang dibatasi", () => {
    expect(safeGatewayReason(undefined)).toBe("gateway error");
    expect(safeGatewayReason({ x: 1 }, "network error")).toBe("network error");
    expect(safeGatewayReason("   ")).toBe("gateway error");
    expect(safeGatewayReason("a".repeat(1000))).toHaveLength(MAX_REASON_CHARS);
    expect(safeErrorReason("bukan Error")).toBe("gateway error");
  });
});

describe("http.ts: galat fetch gateway tidak bocor ke klien", () => {
  it("fetch melempar (pesan memuat URL internal) → reason tersaring", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("request to http://127.0.0.1:51763/api/profiles/sessions failed, reason: connect ECONNREFUSED 127.0.0.1:51763");
    }));
    const r = await fetchGatewaySessions();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(0);
      expect(r.reason).not.toMatch(/127\.0\.0\.1|51763|http:/);
      expect(r.reason).toContain(X);
    }
  });

  it("body galat non-2xx (detail FastAPI) memuat host:port → disaring", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: `upstream gateway.lan:8000 down; token ${TOKEN}` }, { status: 502 })));
    const r = await fetchGatewaySessions();
    expect(r).toEqual({ ok: false, status: 502, reason: `upstream ${X} down; token [disembunyikan]` });
  });

  it("gwPostJson: detail & reason tersaring", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "model host http://10.0.0.9:11434 tidak menjawab" }, { status: 503 })));
    const r = await gwPostJson("/api/model/set", {});
    expect(r).toMatchObject({ ok: false, status: 503, detail: `model host ${X} tidak menjawab` });
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to parse URL from http://127.0.0.1:51763/api/model/set");
    }));
    const r2 = await gwPostJson("/api/model/set", {});
    expect(r2).toEqual({ ok: false, status: 0, reason: `Failed to parse URL from ${X}` });
  });

  it("timeout tetap 'timeout'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }));
    const r = await fetchGatewaySessions();
    expect(r).toEqual({ ok: false, status: 0, reason: "timeout" });
  });
});

describe("mutate.classify", () => {
  it("refusal RPC berisi alamat internal → disaring; klasifikasi busy tetap", () => {
    const e = Object.assign(new Error("x"), { gwStatus: "refused", gwData: { reason: "session busy", detail: "lease held by 10.1.2.3:9000" } });
    expect(classify(e)).toEqual({ ok: false, status: 409, reason: `session busy (lease held by ${X})` });
  });
  it("galat transport → pesan tersaring", () => {
    expect(classify(new Error("socket hang up ws://127.0.0.1:51763/api/ws"))).toEqual({ ok: false, status: 502, reason: `socket hang up ${X}` });
  });
});

describe("safeGatewayReason: review PR #9", () => {
  it("baris kosong beruntun tidak memblokir event loop (ReDoS PY_TRACEBACK)", () => {
    for (const input of ["\n".repeat(200_000), " \n".repeat(100_000), `${"\n".repeat(50_000)}Traceback (most recent call last):\nX: y`]) {
      const t0 = performance.now();
      safeGatewayReason(input);
      expect(performance.now() - t0).toBeLessThan(250);
    }
  });

  it("input raksasa dipotong sebelum regex", () => {
    const t0 = performance.now();
    const out = safeGatewayReason(`gagal /root/a/b ${"x ".repeat(2_000_000)}`);
    expect(performance.now() - t0).toBeLessThan(250);
    expect(out.startsWith("gagal [path disembunyikan]")).toBe(true);
  });

  it("traceback di tengah baris diringkas, awalan tetap, kode sumber tidak bocor", () => {
    const py = 'speak failed: Traceback (most recent call last):\n  File "/root/x.py", line 3, in f\n    raise RuntimeError(secret_var)\nRuntimeError: mati';
    expect(safeGatewayReason(py)).toBe("speak failed: RuntimeError: mati");
  });

  it("teks berawalan 'at' yang bukan frame tidak dibuang", () => {
    expect(safeGatewayReason("Gagal:\n   at least one field required")).toBe("Gagal:\n   at least one field required");
  });

  it("nama direktori akar saja tidak disamarkan; path sesudah ':' disamarkan", () => {
    expect(safeGatewayReason("perintah /run tidak dikenal")).toBe("perintah /run tidak dikenal");
    expect(safeGatewayReason("open failed x:/root/.hermes/a")).toBe("open failed x:[path disembunyikan]");
    expect(safeGatewayReason("pukul 10:30 dan/atau /api/x")).toBe("pukul 10:30 dan/atau /api/x");
  });
});
