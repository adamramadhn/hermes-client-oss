import { describe, expect, it } from "vitest";

import { subscribeClockResume } from "@/hooks/use-now";
import { pushStatusView } from "@/lib/ledger/state";
import type { LedgerPushStatus } from "@/lib/ledger/types";

class FakeDoc extends EventTarget {
  visibilityState = "visible";
}

describe("subscribeClockResume (useNow)", () => {
  it("visibilitychange ke terlihat, focus, dan pageshow memperbarui jam; tersembunyi tidak", () => {
    const doc = new FakeDoc();
    const win = new EventTarget();
    let ticks = 0;
    const off = subscribeClockResume(doc, win, () => ticks++);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(ticks).toBe(0);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("focus"));
    win.dispatchEvent(new Event("pageshow"));
    expect(ticks).toBe(3);
    off();
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("focus"));
    expect(ticks).toBe(3);
  });

  it("HP bangun setelah 10 menit: jam yang diperbarui saat terlihat membuat status 'aktif' jadi basi", () => {
    const loadedAt = Date.parse("2026-12-05T05:00:00.000Z");
    const data: LedgerPushStatus = { fetchedAt: new Date(loadedAt).toISOString(), status: "ok", ringkas: "aktif", suksesTerakhir: new Date(loadedAt).toISOString(), menunggu: 0 };
    const state = { data, error: null, loading: false, lastOkAt: data.fetchedAt, receivedAt: loadedAt };
    let now = new Date(loadedAt + 10_000); // jam terakhir sebelum HP tidur
    expect(pushStatusView(state, now).tone).toBe("ok");
    const doc = new FakeDoc();
    const win = new EventTarget();
    subscribeClockResume(doc, win, () => (now = new Date(loadedAt + 10 * 60_000)));
    doc.dispatchEvent(new Event("visibilitychange")); // HP bangun
    expect(pushStatusView(state, now).tone).toBe("unknown");
  });
});
