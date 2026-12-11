import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── sendWebPush (web-push dan store di-mock) ─────────────────────────────────
const sendNotification = vi.fn();
const listSubscriptions = vi.fn();
const removeSubscriptions = vi.fn();
vi.mock("web-push", () => ({ sendNotification: (...a: unknown[]) => sendNotification(...a) }));
vi.mock("@/lib/push/store", () => ({
  listSubscriptions: () => listSubscriptions(),
  removeSubscriptions: (e: string[]) => removeSubscriptions(e),
}));

const { endpointHash, sendWebPush } = await import("@/lib/push/send");

const sub = (n: number) => ({ endpoint: `https://push.example/rahasia-endpoint-${n}`, keys: { auth: `a${n}`, p256dh: `p${n}` }, added_at: "x" });
const PRIVATE = "vapid-private-RAHASIA-xyz";
const err = (statusCode?: number) => Object.assign(new Error(`gagal https://push.example/rahasia-endpoint ${PRIVATE}`), { statusCode });

describe("sendWebPush", () => {
  beforeEach(() => {
    vi.stubEnv("VAPID_PUBLIC", "pub");
    vi.stubEnv("VAPID_PRIVATE", PRIVATE);
    vi.stubEnv("VAPID_CONTACT", "ops@contoh.id");
    sendNotification.mockReset();
    listSubscriptions.mockReset();
    removeSubscriptions.mockReset().mockResolvedValue(0);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("subscription mati (410/404) dibersihkan otomatis; kegagalan lain dihitung, tidak dibersihkan", async () => {
    listSubscriptions.mockResolvedValue([sub(1), sub(2), sub(3), sub(4), sub(5)]);
    sendNotification
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce(err(410))
      .mockRejectedValueOnce(err(404))
      .mockRejectedValueOnce(err(500))
      .mockRejectedValueOnce(err(undefined));
    const logs: string[] = [];
    const r = await sendWebPush({ title: "t", message: "m" }, { log: (m) => logs.push(m) });
    expect(r).toEqual({ sent: 1, total: 5, gone: 2, failed: 2 });
    expect(removeSubscriptions).toHaveBeenCalledWith([sub(2).endpoint, sub(3).endpoint]);
    // Log: status + hash endpoint saja; endpoint, kunci VAPID, dan pesan galat tidak pernah tercatat.
    const text = logs.join("\n");
    expect(text).toContain(endpointHash(sub(2).endpoint));
    expect(text).toContain("(410)");
    expect(text).toContain("(500)");
    expect(text).toContain("(network)");
    for (const bocor of ["rahasia-endpoint", PRIVATE, "push.example"]) expect(text).not.toContain(bocor);
  });

  it("pembersihan gagal ditulis → tidak melempar", async () => {
    listSubscriptions.mockResolvedValue([sub(1)]);
    sendNotification.mockRejectedValueOnce(err(410));
    removeSubscriptions.mockRejectedValue(new Error("EACCES"));
    await expect(sendWebPush({ title: "t", message: "m" }, { log: () => {} })).resolves.toEqual({ sent: 0, total: 1, gone: 1, failed: 0 });
  });

  it("store tak terbaca → tidak melempar", async () => {
    listSubscriptions.mockRejectedValue(new Error("EACCES"));
    await expect(sendWebPush({ title: "t", message: "m" }, { log: () => {} })).resolves.toEqual({ sent: 0, total: 0, gone: 0, failed: 0 });
  });

  it("Topic diteruskan bila valid (≤ 32 base64url), dibuang bila tidak; tag ikut di payload terenkripsi", async () => {
    listSubscriptions.mockResolvedValue([sub(1)]);
    sendNotification.mockResolvedValue({ statusCode: 201 });
    await sendWebPush({ title: "t", message: "m", tag: "apr-APR-1", priority: 4 }, { topic: "apr-APR-1" });
    expect(sendNotification.mock.calls[0][2]).toMatchObject({ topic: "apr-APR-1", urgency: "high", TTL: 3600 });
    expect(JSON.parse(sendNotification.mock.calls[0][1])).toEqual({ title: "t", message: "m", tag: "apr-APR-1", priority: 4 });
    await sendWebPush({ title: "t", message: "m" }, { topic: "x".repeat(33) });
    await sendWebPush({ title: "t", message: "m" }, { topic: "a b" });
    expect(sendNotification.mock.calls[1][2]).not.toHaveProperty("topic");
    expect(sendNotification.mock.calls[2][2]).not.toHaveProperty("topic");
  });

  it("pemanggil lama (notifier gateway) tanpa opsi: perilaku kirim sama seperti sebelumnya", async () => {
    listSubscriptions.mockResolvedValue([sub(1)]);
    sendNotification.mockResolvedValue({ statusCode: 201 });
    const r = await sendWebPush({ title: "Approval needed", message: "x", priority: 4, url: "/s/1" });
    expect(r.sent).toBe(1);
    expect(sendNotification.mock.calls[0][2]).toEqual({
      vapidDetails: { subject: "mailto:ops@contoh.id", publicKey: "pub", privateKey: PRIVATE },
      TTL: 3600,
      urgency: "high",
      timeout: 10_000,
    });
  });

  it("VAPID belum dikonfigurasi → tidak mengirim", async () => {
    vi.stubEnv("VAPID_PRIVATE", "");
    expect(await sendWebPush({ title: "t", message: "m" })).toEqual({ sent: 0, total: 0, gone: 0, failed: 0 });
    expect(listSubscriptions).not.toHaveBeenCalled();
  });
});

// ── sw.js: handler push ──────────────────────────────────────────────────────
interface Shown {
  title: string;
  options: Record<string, unknown>;
}

function loadServiceWorker() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: Shown[] = [];
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => (handlers[type] = fn),
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
    clients: {},
    location: { origin: "https://hermes.contoh.id" },
    skipWaiting: () => {},
  };
  const source = readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
  vm.runInNewContext(source, { self, caches: {}, fetch: () => Promise.reject(new Error("no")), URL, Response, console });
  const push = async (data: unknown) => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.push({
      data: data === undefined ? null : { json: () => data, text: () => JSON.stringify(data) },
      waitUntil: (p: Promise<unknown>) => (pending = p),
    });
    await pending;
    return shown.at(-1)!;
  };
  return { push };
}

describe("sw.js push", () => {
  it("perilaku lama utuh: tanpa tag → tag = url (notifikasi gateway tidak berubah)", async () => {
    const { push } = loadServiceWorker();
    expect(await push({ title: "Approval needed", message: "sesi: rm -rf", tags: ["warning"], priority: 4, url: "/s/abc" })).toEqual({
      title: "⚠️ Approval needed",
      options: {
        body: "sesi: rm -rf",
        icon: "/icons/icon-v2-192.png",
        badge: "/icons/icon-v2-192.png",
        tag: "/s/abc",
        renotify: true,
        requireInteraction: true,
        data: { url: "/s/abc" },
      },
    });
    expect(await push({ title: "Turn finished", message: "x", tags: ["white_check_mark"], priority: 3, url: "/s/1" })).toMatchObject({
      title: "✅ Turn finished",
      options: { tag: "/s/1", requireInteraction: false },
    });
    expect((await push({ title: "Test", message: "Push works", tags: ["bell"], url: "/" })).options.tag).toBe("/");
    expect((await push({ message: "x", url: "https://evil.example/" })).options).toMatchObject({ tag: "/", data: { url: "/" } });
  });

  it("tag valid dari payload dipakai (satu notifikasi per APR)", async () => {
    const { push } = loadServiceWorker();
    const n = await push({ title: "Approval baru · APR-12", message: "PRJ-3", url: "/ledger", tag: "apr-APR-12", priority: 4, tags: ["warning"] });
    expect(n).toEqual({
      title: "⚠️ Approval baru · APR-12",
      options: {
        body: "PRJ-3",
        icon: "/icons/icon-v2-192.png",
        badge: "/icons/icon-v2-192.png",
        tag: "apr-APR-12",
        renotify: true,
        requireInteraction: true,
        data: { url: "/ledger" },
      },
    });
  });

  it.each([
    ["kosong", ""],
    ["spasi", "apr APR-1"],
    ["path", "../x"],
    ["terlalu panjang", "a".repeat(65)],
    ["angka", 12],
    ["objek", { x: 1 }],
    ["null", null],
    ["unicode", "apr-ÄPR"],
  ])("tag tidak valid (%s) → kembali ke perilaku lama tag = url", async (_label, tag) => {
    const { push } = loadServiceWorker();
    expect((await push({ title: "x", message: "y", url: "/ledger", tag })).options.tag).toBe("/ledger");
  });

  it("payload bukan JSON tetap tampil dengan tag = '/'", async () => {
    const { push } = loadServiceWorker();
    const shown: Shown = await push(undefined);
    expect(shown).toMatchObject({ title: "Hermes", options: { body: "", tag: "/" } });
  });
});
