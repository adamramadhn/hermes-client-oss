import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WidgetView, updatedLabel, type WidgetViewProps } from "@/components/widget/widget-view";
import type { WidgetSummaryInternal } from "@/lib/widget/summary";

const base: WidgetSummaryInternal = {
  ok: true,
  generated_at: "2026-11-30T03:00:00.000Z",
  attention: [],
  running: [],
  latest: [],
  stats: { sessions_today: 0, last_active_at: null },
};

const render = (props: Partial<WidgetViewProps>) =>
  renderToStaticMarkup(createElement(WidgetView, { state: "ready", data: base, onRetry: () => {}, ...props }));

describe("/widget view", () => {
  it("empty state: calm card, no approval buttons, footer link to the full app", () => {
    const html = render({});
    expect(html).toContain("Perlu perhatian");
    expect(html).toContain('data-testid="widget-calm"');
    expect(html).toContain("Semua tenang");
    expect(html).not.toContain("Setujui");
    expect(html).toContain("Tidak ada sesi yang sedang bekerja.");
    expect(html).toContain('href="/"');
    expect(html).toContain("Buka aplikasi penuh");
    expect(html).toContain('id="perhatian"');
  });

  it("approval pending: interactive Setujui/Tolak; clarify is read-only; running rows link to the session", () => {
    const html = render({
      data: {
        ...base,
        attention: [
          {
            session_id: "s-1",
            title: "Deploy blog",
            kind: "approval",
            request_id: "p-1",
            command: "git push origin main",
            description: "Push ke produksi",
            execution_generation: 4,
          },
          {
            session_id: "s-2",
            title: "Riset",
            kind: "clarify",
            request_id: null,
            command: null,
            description: "Pakai sumber mana?",
            execution_generation: null,
          },
        ],
        running: [{ session_id: "s 3", title: "Sesi jalan" }],
      },
      decisions: [],
      onDecide: () => {},
    });
    expect(html).toContain('data-testid="widget-approval"');
    expect(html).toContain("Deploy blog");
    expect(html).toContain("git push origin main");
    expect(html).toContain("Setujui");
    expect(html).toContain("Tolak");
    expect(html).not.toContain("Semua tenang");
    // Clarify: no answer controls, only a hand-off to the app.
    expect(html).toContain('data-testid="widget-clarify"');
    expect(html).toContain("Jawab di aplikasi");
    expect(html).toContain('href="/s/s-2"');
    expect(html).toContain('href="/s/s%203"');
  });

  it("destructive command warns about the double tap", () => {
    const html = render({
      data: {
        ...base,
        attention: [
          { session_id: "s", title: "T", kind: "approval", request_id: "p", command: "rm -rf /tmp/x", description: null, execution_generation: 1 },
        ],
      },
      onDecide: () => {},
    });
    expect(html).toContain("ketuk Setujui dua kali");
  });

  it("decided approval collapses to its outcome", () => {
    const html = render({
      data: {
        ...base,
        attention: [
          { session_id: "s", title: "T", kind: "approval", request_id: "p", command: "ls", description: null, execution_generation: 1 },
        ],
      },
      decisions: [{ prompt_id: "p", busy: false, error: null, decision: "deny" }],
    });
    expect(html).toContain("Ditolak");
    expect(html).not.toContain("Setujui</");
  });

  it("loading, error and offline are explicit (never blank)", () => {
    expect(render({ state: "loading", data: null })).toContain("Memuat status Hermes");
    const offline = render({ state: "offline", data: null });
    expect(offline).toContain("Kamu sedang offline");
    expect(offline).toContain("Coba lagi");
    const error = render({ state: "error", data: base, errorReason: "gateway_unavailable" });
    expect(error).toContain("Gateway tidak bisa dihubungi");
    expect(error).toContain("mungkin sudah lama");
    expect(error).toContain("Perlu perhatian"); // stale data kept
  });

  it("formats the freshness label as HH:MM", () => {
    expect(updatedLabel("2026-11-30T03:07:00.000Z")).toMatch(/^Diperbarui \d{2}:\d{2}$/);
    expect(updatedLabel(null)).toBe("Memuat…");
  });
});
