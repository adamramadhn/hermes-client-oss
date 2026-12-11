import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/gw/audio/summarize/route";

function req() {
  return new NextRequest("http://localhost/api/gw/audio/summarize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Balasan panjang yang perlu diringkas." }),
  });
}

describe("POST /api/gw/audio/summarize: konfigurasi LLM dari env, gagal-tertutup", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    ["kedua env kosong", "", ""],
    ["hanya base URL", "https://llm.contoh.id/v1", ""],
    ["hanya API key", "", "kunci-dummy"],
    ["hanya spasi", "  ", "  "],
  ])("%s → 503 unconfigured, tanpa panggilan keluar", async (_nama, base, key) => {
    vi.stubEnv("LLM_SUMMARY_BASE_URL", base);
    vi.stubEnv("LLM_SUMMARY_API_KEY", key);
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, reason: "unconfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("env lengkap → memanggil base URL dari env (bukan default bawaan)", async () => {
    vi.stubEnv("LLM_SUMMARY_BASE_URL", "https://llm.contoh.id/v1/");
    vi.stubEnv("LLM_SUMMARY_API_KEY", "kunci-dummy");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "Ringkasan singkat." } }] }), { status: 200 })
    );
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://llm.contoh.id/v1/chat/completions");
  });
});
