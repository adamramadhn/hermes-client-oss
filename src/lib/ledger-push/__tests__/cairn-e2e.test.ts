/**
 * E2E ke Cairn LOKAL berdata palsu (bukan produksi). Dilewati kecuali
 * CAIRN_E2E_URL dan CAIRN_E2E_TOKEN_AGENT di-set. Hanya membaca.
 *
 *   CAIRN_E2E_URL=http://127.0.0.1:7421 CAIRN_E2E_TOKEN_AGENT=$CAIRN_TOKEN_AGENT \
 *     npx vitest run src/lib/ledger-push/__tests__/cairn-e2e.test.ts
 */
import { describe, expect, it } from "vitest";

import { reconcile } from "@/lib/ledger-push/plan";
import { fetchWaiting, watchClient } from "@/lib/ledger-push/source";

const url = process.env.CAIRN_E2E_URL;
const token = process.env.CAIRN_E2E_TOKEN_AGENT;
const run = Boolean(url && token);

describe.skipIf(!run)("e2e: Cairn lokal dengan token agent", () => {
  it("menolak menjalankan e2e terhadap port produksi 7420", () => {
    expect(new URL(url!).port).not.toBe("7420");
  });

  it("token agent bisa membaca daftar waiting; hanya id/project/dibuat yang keluar", async () => {
    const r = await fetchWaiting(watchClient({ url: url!, token: token! }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dibuang).toBe(0);
    expect(r.approvals.length).toBeGreaterThan(0);
    for (const a of r.approvals) {
      expect(Object.keys(a).sort()).toEqual(["dibuat", "id", "project"]);
      expect(a.id).toMatch(/^APR-\d+$/);
      expect(a.project).toMatch(/^PRJ-\d+$/);
    }
    // Dua siklus beruntun: yang kedua tidak menemukan apa pun yang baru.
    const first = reconcile(null, r.approvals, new Date());
    const again = await fetchWaiting(watchClient({ url: url!, token: token! }));
    expect(again.ok && reconcile(first.state, again.approvals, new Date()).baru).toEqual([]);
  });

  it("token salah → auth, pesan menyebut CAIRN_TOKEN_WATCH", async () => {
    const r = await fetchWaiting(watchClient({ url: url!, token: "x".repeat(64) }));
    expect(r).toEqual({ ok: false, error: { kind: "auth", pesan: "Cairn menolak token agent (401). Periksa CAIRN_TOKEN_WATCH di server." } });
  });
});
