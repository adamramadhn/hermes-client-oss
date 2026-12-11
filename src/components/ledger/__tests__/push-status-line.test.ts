import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PushStatusLine } from "@/components/ledger/ledger-bits";
import { pushStatusView } from "@/lib/ledger/state";
import type { LedgerPushStatus } from "@/lib/ledger/types";

const NOW = new Date("2026-12-05T05:00:00.000Z");
const status = (over: Partial<LedgerPushStatus>): LedgerPushStatus => ({
  fetchedAt: NOW.toISOString(),
  status: "ok",
  ringkas: "aktif",
  suksesTerakhir: new Date(NOW.getTime() - 20_000).toISOString(),
  menunggu: 2,
  ...over,
});
const render = (data: LedgerPushStatus | null, error: { kind: "unreachable"; pesan: string } | null = null) =>
  renderToStaticMarkup(
    createElement(PushStatusLine, { view: pushStatusView({ data, error, loading: false, lastOkAt: data?.fetchedAt ?? null }, NOW) })
  );

describe("PushStatusLine", () => {
  it("aktif: role=status, nada ok, waktu cek", () => {
    const html = render(status({}));
    expect(html).toContain('role="status"');
    expect(html).toContain('data-push-status="ok"');
    expect(html).toContain("Push approval aktif · cek ");
    expect(html).toContain("bg-status-connected");
  });

  it("mati: role=alert, kotak merah, alasan dan instruksi cek manual", () => {
    const html = render(status({ status: "down", ringkas: "nonaktif: /proc/<pid>/stat tidak terbaca; proses tunggal tidak bisa dijamin" }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-push-status="down"');
    expect(html).toContain("border-status-error/50");
    // Teks di-escape oleh React (tanpa HTML mentah dari server).
    expect(html).toContain("Push approval MATI: nonaktif: /proc/&lt;pid&gt;/stat tidak terbaca; proses tunggal tidak bisa dijamin.");
    expect(html).toContain("cek ledger secara manual");
  });

  it("status gagal dimuat: role=alert, bukan 'aktif'", () => {
    const html = render(null, { kind: "unreachable", pesan: "x" });
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-push-status="unknown"');
    expect(html).not.toContain("aktif");
  });
});
