import { describe, expect, it, vi } from "vitest";

import { reloadApp } from "@/lib/pwa/reload-app";

describe("reloadApp", () => {
  it("memperbarui service worker dulu, lalu memuat ulang", async () => {
    const order: string[] = [];
    const update = vi.fn(async () => void order.push("update"));
    const reload = vi.fn(() => void order.push("reload"));
    await reloadApp({ getRegistration: async () => ({ update }), reload });
    expect(order).toEqual(["update", "reload"]);
  });

  it("tanpa registrasi SW / update gagal → tetap memuat ulang tepat sekali", async () => {
    for (const getRegistration of [async () => undefined, async () => ({ update: async () => Promise.reject(new Error("offline")) })]) {
      const reload = vi.fn();
      await reloadApp({ getRegistration, reload });
      expect(reload).toHaveBeenCalledTimes(1);
    }
  });

  it("update yang menggantung dibatasi waktu", async () => {
    const reload = vi.fn();
    await reloadApp({ getRegistration: async () => ({ update: () => new Promise(() => {}) }), reload, timeoutMs: 20 });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
