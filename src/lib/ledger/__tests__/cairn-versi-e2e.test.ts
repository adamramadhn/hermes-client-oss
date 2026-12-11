/**
 * E2E ke Cairn LOKAL berdata palsu (bukan produksi): alur `versi` end-to-end lewat
 * proxy (handleLedgerRequest). MENULIS data (membuat & memutuskan approval), jadi hanya
 * untuk instans lokal hasil scripts/cairn-seed.sh. Dilewati kecuali ketiga env di-set:
 *
 *   CAIRN_E2E_URL=http://127.0.0.1:27431 CAIRN_E2E_TOKEN_OWNER=... CAIRN_E2E_TOKEN_AGENT=... \
 *     npx vitest run src/lib/ledger/__tests__/cairn-versi-e2e.test.ts
 *
 * Tambahkan CAIRN_E2E_WAJIB_VERSI=1 bila Cairn dijalankan dengan CAIRN_DECIDE_WAJIB_VERSI=1.
 */
import { describe, expect, it } from "vitest";

import { handleLedgerRequest } from "@/lib/ledger/handler";
import type { CairnApproval, LedgerOverview } from "@/lib/ledger/types";

const url = process.env.CAIRN_E2E_URL;
const owner = process.env.CAIRN_E2E_TOKEN_OWNER;
const agent = process.env.CAIRN_E2E_TOKEN_AGENT;
const wajib = process.env.CAIRN_E2E_WAJIB_VERSI === "1";
const run = Boolean(url && owner && agent);

const DEV = { nodeEnv: "development", teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: "1" };
let seq = 0;

async function proxy(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "sec-fetch-site": "same-origin" };
  if (body !== undefined) Object.assign(headers, { "content-type": "application/json", "idempotency-key": `e2e-versi-${Date.now()}-${seq++}` });
  const res = await handleLedgerRequest(
    new Request(`http://localhost:3900/api/ledger/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    path.split("/"),
    { access: DEV, cairn: { url: url!, token: owner! } }
  );
  return { status: res.status, body: await res.json() };
}

async function cairnAgent(path: string, body: unknown): Promise<CairnApproval> {
  const res = await fetch(new URL(path, url!), {
    method: "POST",
    headers: { authorization: `Bearer ${agent}`, "content-type": "application/json", "x-cairn-actor": "e2e@agent" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as CairnApproval;
}

const waiting = async () => ((await proxy("GET", "overview")).body as LedgerOverview).approvals;

describe.skipIf(!run)("e2e: versi approval lewat proxy ke Cairn lokal", () => {
  it("menolak port produksi 7420", () => {
    expect(new URL(url!).port).not.toBe("7420");
  });

  it("overview membawa versi (16 heks) dan digantikan_oleh pada tiap approval", async () => {
    const list = await waiting();
    expect(list.length).toBeGreaterThan(0);
    for (const a of list) {
      expect(a.versi).toMatch(/^[0-9a-f]{16}$/);
      expect("digantikan_oleh" in a).toBe(true);
    }
  });

  it("approval tergantikan: versi lama → versi_basi; versi baru → digantikan; tanpa versi → digantikan (kecuali wajib); pengganti bisa diputuskan", async () => {
    const lama = (await waiting()).find((a) => a.jenis === "spec" && a.task);
    expect(lama).toBeDefined();
    const versiLama = lama!.versi!;
    const baru = await cairnAgent("/ledger/approvals", { task: lama!.task, jenis: "spec", kartu: { keputusan: "Versi baru e2e" } });

    // 1. versi lama (yang dilihat halaman basi) → 409 versi_basi, tak ada keputusan tercatat
    const basi = await proxy("POST", `approvals/${lama!.id}/decide`, { keputusan: "setuju", versi: versiLama });
    expect(basi.status).toBe(409);
    expect(basi.body.error).toMatchObject({ kind: "conflict", aturan: "versi_basi" });

    // 2. versi terkini dari Cairn tetapi sudah digantikan → 409 digantikan
    const sekarang = (await waiting()).find((a) => a.id === lama!.id)!;
    expect(sekarang.digantikan_oleh).toBe(baru.id);
    expect(sekarang.versi).not.toBe(versiLama);
    const diganti = await proxy("POST", `approvals/${lama!.id}/decide`, { keputusan: "setuju", versi: sekarang.versi });
    expect(diganti.status).toBe(409);
    expect(diganti.body.error).toMatchObject({ kind: "conflict", aturan: "digantikan" });

    // 3. tanpa versi: Cairn lama-kompatibel → tetap ditolak karena digantikan (atau 422 bila server mewajibkan versi)
    const tanpa = await proxy("POST", `approvals/${lama!.id}/decide`, { keputusan: "setuju" });
    if (wajib) expect(tanpa.body.error).toMatchObject({ kind: "validation", aturan: "versi_wajib" });
    else expect(tanpa.body.error).toMatchObject({ kind: "conflict", aturan: "digantikan" });

    // 4. approval pengganti: versi benar → 200; kirim ulang identik dgn versi lama → replayed
    const barisBaru = (await waiting()).find((a) => a.id === baru.id)!;
    const ok = await proxy("POST", `approvals/${baru.id}/decide`, { keputusan: "setuju", catatan: "e2e", versi: barisBaru.versi });
    expect(ok.status).toBe(200);
    expect(ok.body.replayed).toBe(false);
    expect(ok.body.approval.status).toBe("decided");
    const ulang = await proxy("POST", `approvals/${baru.id}/decide`, { keputusan: "setuju", catatan: "e2e", versi: barisBaru.versi });
    expect(ulang.status).toBe(200);
    expect(ulang.body.replayed).toBe(true);

    // 5. keputusan berbeda pada approval yang sudah diputuskan → bukan_waiting
    const beda = await proxy("POST", `approvals/${baru.id}/decide`, { keputusan: "tolak", catatan: "x", versi: barisBaru.versi });
    expect(beda.status).toBe(409);
    expect(beda.body.error).toMatchObject({ kind: "conflict", aturan: "bukan_waiting" });
  });

  it("versi berbentuk salah ditolak proxy (422) sebelum sampai ke Cairn", async () => {
    const a = (await waiting())[0];
    const r = await proxy("POST", `approvals/${a.id}/decide`, { keputusan: "setuju", versi: "bukan-heks" });
    expect(r.status).toBe(422);
    expect((await waiting()).some((x) => x.id === a.id)).toBe(true);
  });

  it("Cairn mati: pesan galat tidak membocorkan host/port", async () => {
    const res = await handleLedgerRequest(
      new Request("http://localhost:3900/api/ledger/summary"),
      ["summary"],
      { access: DEV, cairn: { url: "http://127.0.0.1:1", token: owner! } }
    );
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toMatch(/127\.0\.0\.1|:1\b/);
  });
});
