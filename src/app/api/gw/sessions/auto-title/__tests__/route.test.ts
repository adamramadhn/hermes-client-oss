import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway/server", () => ({ fetchGatewaySessions: vi.fn() }));
vi.mock("@/lib/gateway/mutate", () => ({ mutateSession: vi.fn() }));

import { POST } from "@/app/api/gw/sessions/auto-title/route";
import { mutateSession } from "@/lib/gateway/mutate";
import { fetchGatewaySessions } from "@/lib/gateway/server";

const SID = "sess-1";
const DEFAULT_TITLE = "Sesi baru · 5 Des 10:00 · ab12";

function req() {
  return new NextRequest("http://localhost/api/gw/sessions/auto-title", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session_id: SID, text: "Tolong bantu rapikan konfigurasi nginx saya" }),
  });
}

describe("POST /api/gw/sessions/auto-title: LLM dari env, tanpa default pribadi", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(fetchGatewaySessions).mockResolvedValue({
      ok: true,
      data: { sessions: [{ id: SID, title: DEFAULT_TITLE }] },
    } as never);
    vi.mocked(mutateSession).mockResolvedValue({ ok: true } as never);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    ["kedua env kosong", "", ""],
    ["hanya base URL", "https://llm.contoh.id/v1", ""],
    ["hanya API key", "", "kunci-dummy"],
  ])("%s → tidak ada panggilan LLM, judul fallback deterministik", async (_nama, base, key) => {
    vi.stubEnv("LLM_SUMMARY_BASE_URL", base);
    vi.stubEnv("LLM_SUMMARY_API_KEY", key);
    const res = await POST(req());
    const body = (await res.json()) as { ok: boolean; source?: string };
    expect(body).toMatchObject({ ok: true, source: "fallback" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mutateSession).toHaveBeenCalledTimes(1);
  });

  it("env lengkap → memanggil base URL dari env", async () => {
    vi.stubEnv("LLM_SUMMARY_BASE_URL", "https://llm.contoh.id/v1");
    vi.stubEnv("LLM_SUMMARY_API_KEY", "kunci-dummy");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "Rapikan konfigurasi nginx" } }] }), { status: 200 })
    );
    const res = await POST(req());
    expect(((await res.json()) as { source: string }).source).toBe("llm");
    expect(fetchMock.mock.calls[0][0]).toBe("https://llm.contoh.id/v1/chat/completions");
  });
});
