import { afterEach, describe, expect, it, vi } from "vitest";

import { postLedgerDecision } from "@/lib/ledger/client";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("postLedgerDecision", () => {
  it("mengirim versi di body JSON dan Idempotency-Key di header", async () => {
    const fn = stubFetch(200, { approval: {}, replayed: false });
    await postLedgerDecision("APR-1", { keputusan: "setuju", versi: "0123456789abcdef" }, "hc-kunci-1");
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/ledger/approvals/APR-1/decide");
    expect(JSON.parse(init.body as string)).toEqual({ keputusan: "setuju", versi: "0123456789abcdef" });
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe("hc-kunci-1");
  });

  it("409 membawa aturan yang dikenal ke LedgerError", async () => {
    stubFetch(409, { error: { kind: "conflict", pesan: "berubah", aturan: "versi_basi" } });
    const r = await postLedgerDecision("APR-1", { keputusan: "setuju" }, "hc-kunci-1");
    expect(r).toEqual({ ok: false, error: { kind: "conflict", pesan: "berubah", aturan: "versi_basi" } });
  });

  it("aturan tak dikenal dibuang", async () => {
    stubFetch(409, { error: { kind: "conflict", pesan: "berubah", aturan: "<script>" } });
    const r = await postLedgerDecision("APR-1", { keputusan: "setuju" }, "hc-kunci-1");
    expect(r).toEqual({ ok: false, error: { kind: "conflict", pesan: "berubah" } });
  });
});
