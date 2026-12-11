import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUTH_EXPIRED_EVENT,
  PESAN_SESI_HABIS,
  periksaSesiSetelahPutus,
  sesiHabisDariRespons,
  sesiHabisSetelahGagalJaringan,
} from "@/lib/auth/sesi-akses";

/** Respons tiruan termasuk bentuk yang tak bisa dibuat konstruktor Response (opaqueredirect, redirected). */
function respons(o: { status?: number; type?: string; redirected?: boolean; url?: string; json?: unknown; contentType?: string }): Response {
  const headers = new Headers(o.contentType ? { "content-type": o.contentType } : o.json !== undefined ? { "content-type": "application/json" } : {});
  const body = o.json === undefined ? "" : JSON.stringify(o.json);
  return {
    status: o.status ?? 200,
    ok: (o.status ?? 200) >= 200 && (o.status ?? 200) < 300,
    type: o.type ?? "basic",
    redirected: o.redirected ?? false,
    url: o.url ?? "https://pwa.contoh.id/api/x",
    headers,
    clone() {
      return respons(o);
    },
    async json() {
      return JSON.parse(body);
    },
  } as unknown as Response;
}

const AKSES_401 = { status: 401, json: { ok: false, reason: "akses ditolak", error: { kind: "access", pesan: "akses ditolak" } } };
const OPAQUE = { status: 0, type: "opaqueredirect", url: "" };
const tunggu = () => new Promise((r) => setTimeout(r, 5));

let events: string[];
beforeEach(() => {
  events = [];
  const w = new EventTarget();
  w.addEventListener(AUTH_EXPIRED_EVENT, () => events.push(AUTH_EXPIRED_EVENT));
  vi.stubGlobal("window", w);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await tunggu(); // probe bersama di-reset setelah satu tick
});

describe("sesiHabisDariRespons", () => {
  it.each([
    ["opaqueredirect (redirect: manual ke login Access)", OPAQUE, true],
    ["redirected ke *.cloudflareaccess.com", { redirected: true, url: "https://tim.cloudflareaccess.com/cdn-cgi/access/login/x" }, true],
    ["401 kind access (middleware MG)", AKSES_401, true],
    ["401 polos dari edge (bukan JSON)", { status: 401, contentType: "text/html" }, true],
    ["401 JSON tanpa error.kind", { status: 401, json: { ok: false } }, false],
    ["401 JSON error tanpa kind", { status: 401, json: { ok: false, error: { pesan: "x" } } }, false],
    ["401 JSON null", { status: 401, json: null }, false],
    ["401 JSON kind lain (galat aplikasi)", { status: 401, json: { ok: false, error: { kind: "auth" } } }, false],
    ["403 kind access (email di luar allowlist)", { status: 403, json: { error: { kind: "access" } } }, false],
    ["502 gateway unreachable", { status: 502, json: { ok: false, reason: "gateway unreachable" } }, false],
    ["redirect ke host lain", { redirected: true, url: "https://lain.contoh.id/" }, false],
    ["200", { status: 200, json: { ok: true } }, false],
  ])("%s → %s", async (_, o, harap) => {
    expect(await sesiHabisDariRespons(respons(o as Parameters<typeof respons>[0]))).toBe(harap);
  });
});

it("401 ber-content-type JSON tetapi tak terurai → bukan sesi habis", async () => {
  const r = { ...respons({ status: 401, contentType: "application/json" }), clone: () => ({ json: async () => { throw new SyntaxError("x"); } }) } as unknown as Response;
  expect(await sesiHabisDariRespons(r)).toBe(false);
});

describe("sesiHabisSetelahGagalJaringan (probe)", () => {
  it("probe /api/build-id dengan redirect: manual; opaqueredirect → sesi habis", async () => {
    const f = vi.fn(async () => respons(OPAQUE));
    expect(await sesiHabisSetelahGagalJaringan(f as unknown as typeof fetch)).toBe(true);
    expect(f).toHaveBeenCalledWith("/api/build-id", expect.objectContaining({ redirect: "manual", cache: "no-store" }));
  });

  it("401 akses → sesi habis; 200 → bukan; probe melempar → benar-benar luring", async () => {
    expect(await sesiHabisSetelahGagalJaringan((async () => respons(AKSES_401)) as unknown as typeof fetch)).toBe(true);
    await tunggu();
    expect(await sesiHabisSetelahGagalJaringan((async () => respons({ status: 200 })) as unknown as typeof fetch)).toBe(false);
    await tunggu();
    expect(
      await sesiHabisSetelahGagalJaringan((async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch)
    ).toBe(false);
  });

  it("kegagalan bersamaan berbagi satu probe", async () => {
    const f = vi.fn(async () => respons(OPAQUE));
    const hasil = await Promise.all([1, 2, 3].map(() => sesiHabisSetelahGagalJaringan(f as unknown as typeof fetch)));
    expect(hasil).toEqual([true, true, true]);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("periksaSesiSetelahPutus (EventSource onerror): sesi habis → event overlay; luring → tidak", async () => {
    periksaSesiSetelahPutus((async () => respons(OPAQUE)) as unknown as typeof fetch);
    await tunggu();
    expect(events).toEqual([AUTH_EXPIRED_EVENT]);
    events.length = 0;
    periksaSesiSetelahPutus((async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch);
    await tunggu();
    expect(events).toEqual([]);
  });
});

// ── Klien gateway & ledger: sesi habis ≠ "unreachable" ───────────────────────

/** fetch global: path → respons/galat. Probe /api/build-id ikut lewat sini. */
function fetchGlobal(peta: Record<string, () => Response>) {
  vi.stubGlobal("fetch", async (url: string) => {
    const f = peta[String(url).split("?")[0]];
    if (!f) throw new Error(`tak terduga: ${url}`);
    return f();
  });
}
const lempar = () => {
  throw new TypeError("Failed to fetch");
};

describe("klien gateway", () => {
  it("fetch melempar + probe = redirect login → alasan 'sesi login habis' + overlay (bukan network/unreachable)", async () => {
    const { fetchProxySessions } = await import("@/lib/gateway/client");
    fetchGlobal({ "/api/gw/sessions": lempar, "/api/build-id": () => respons(OPAQUE) });
    expect(await fetchProxySessions()).toEqual({ ok: false, reason: PESAN_SESI_HABIS });
    expect(events).toEqual([AUTH_EXPIRED_EVENT]);
  });

  it("fetch melempar + probe juga melempar → tetap galat jaringan, tanpa overlay", async () => {
    const { fetchProxySessions } = await import("@/lib/gateway/client");
    fetchGlobal({ "/api/gw/sessions": lempar, "/api/build-id": lempar });
    expect(await fetchProxySessions()).toEqual({ ok: false, reason: "Failed to fetch" });
    expect(events).toEqual([]);
  });

  it("401 kind access dari middleware → sesi habis; 502 'gateway unreachable' → tetap galat gateway", async () => {
    const { fetchProxySessions, fetchProxyMessages } = await import("@/lib/gateway/client");
    fetchGlobal({ "/api/gw/sessions": () => respons(AKSES_401) });
    expect(await fetchProxySessions()).toEqual({ ok: false, reason: PESAN_SESI_HABIS });
    events.length = 0;
    fetchGlobal({ "/api/gw/sessions/s1/messages": () => respons({ status: 502, json: { ok: false, reason: "gateway unreachable" } }) });
    expect(await fetchProxyMessages("s1")).toEqual({ ok: false, reason: "gateway unreachable" });
    expect(events).toEqual([]);
  });

  it("chat (POST) dan widget: sesi habis terdeteksi; widget luring sungguhan tetap 'offline'", async () => {
    const { sendProxyChat, fetchProxyWidget } = await import("@/lib/gateway/client");
    fetchGlobal({ "/api/gw/chat": lempar, "/api/build-id": () => respons(AKSES_401) });
    expect(await sendProxyChat("s1", "halo")).toEqual({ ok: false, reason: PESAN_SESI_HABIS });
    await tunggu();
    fetchGlobal({ "/api/gw/widget": () => respons(AKSES_401) });
    expect(await fetchProxyWidget()).toEqual({ ok: false, reason: PESAN_SESI_HABIS });
    await tunggu();
    fetchGlobal({ "/api/gw/widget": lempar, "/api/build-id": lempar });
    expect(await fetchProxyWidget()).toEqual({ ok: false, reason: "network error", offline: true });
  });

  it("widget: AbortError/TimeoutError → 'timeout' tanpa probe sesi", async () => {
    const { fetchProxyWidget } = await import("@/lib/gateway/client");
    for (const name of ["AbortError", "TimeoutError"]) {
      const probe = vi.fn(() => respons(OPAQUE));
      fetchGlobal({
        "/api/gw/widget": () => {
          throw new DOMException("dibatalkan", name);
        },
        "/api/build-id": probe,
      });
      expect(await fetchProxyWidget(), name).toEqual({ ok: false, reason: "timeout", offline: false });
      expect(probe, name).not.toHaveBeenCalled();
      await tunggu();
    }
    expect(events).toEqual([]);
  });

  it("health: fetch melempar + sesi habis → bukan 'proxy unreachable'", async () => {
    const { fetchProxyHealth } = await import("@/lib/gateway/client");
    fetchGlobal({ "/api/gw/health": lempar, "/api/build-id": () => respons(OPAQUE) });
    expect(await fetchProxyHealth()).toEqual({ ok: false, hasToken: true, reason: PESAN_SESI_HABIS });
    await tunggu();
    fetchGlobal({ "/api/gw/health": lempar, "/api/build-id": lempar });
    expect(await fetchProxyHealth()).toEqual({ ok: false, hasToken: false, reason: "proxy unreachable" });
  });
});

describe("klien ledger", () => {
  it("401 kind access → error access 'sesi login habis' + overlay; 403 allowlist → galat biasa tanpa overlay", async () => {
    const { fetchLedgerOverview: fetchOverview } = await import("@/lib/ledger/client");
    fetchGlobal({ "/api/ledger/overview": () => respons(AKSES_401) });
    expect(await fetchOverview()).toEqual({ ok: false, error: { kind: "access", pesan: PESAN_SESI_HABIS } });
    expect(events).toEqual([AUTH_EXPIRED_EVENT]);
    events.length = 0;
    fetchGlobal({ "/api/ledger/overview": () => respons({ status: 403, json: { error: { kind: "access", pesan: "akun tidak diizinkan" } } }) });
    const r = await fetchOverview();
    expect(r).toMatchObject({ ok: false, error: { kind: "access", pesan: "akun tidak diizinkan" } });
    expect(events).toEqual([]);
  });

  it("fetch melempar: sesi habis → access; luring → unreachable", async () => {
    const { fetchLedgerOverview: fetchOverview } = await import("@/lib/ledger/client");
    fetchGlobal({ "/api/ledger/overview": lempar, "/api/build-id": () => respons(OPAQUE) });
    expect(await fetchOverview()).toMatchObject({ ok: false, error: { kind: "access", pesan: PESAN_SESI_HABIS } });
    await tunggu();
    fetchGlobal({ "/api/ledger/overview": lempar, "/api/build-id": lempar });
    expect(await fetchOverview()).toMatchObject({ ok: false, error: { kind: "unreachable" } });
  });
});

describe("daftar sesi & overlay", () => {
  it("nasibGagalMuat: sesi habis tidak pernah jadi 'Gateway unreachable — demo'", async () => {
    const { nasibGagalMuat } = await import("@/hooks/use-gateway-sessions");
    expect(nasibGagalMuat(PESAN_SESI_HABIS, false)).toBe("sesi-habis");
    expect(nasibGagalMuat(PESAN_SESI_HABIS, true)).toBe("sesi-habis");
    expect(nasibGagalMuat("Failed to fetch", false)).toBe("demo");
    expect(nasibGagalMuat("gateway unreachable", true)).toBe("pertahankan");
  });

  it("tombol overlay = navigasi penuh ke '/', bukan reload di tempat", async () => {
    const { muatUlangUntukLogin } = await import("@/components/pwa/auth-expiry-overlay");
    const assign = vi.fn();
    muatUlangUntukLogin({ assign });
    expect(assign).toHaveBeenCalledWith("/");
  });
});

// ── Service worker ──────────────────────────────────────────────────────────

function muatSw(jaringan: () => Promise<Response>) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const disimpan: string[] = [];
  const cacheIsi: Record<string, Response> = { "/": new Response("<html>shell lama</html>", { status: 200 }) };
  const cache = {
    put: async (k: string | Request) => {
      disimpan.push(typeof k === "string" ? k : k.url);
    },
    match: async (k: string) => cacheIsi[k],
  };
  const caches = {
    open: async () => cache,
    match: async (k: string | Request) => cacheIsi[typeof k === "string" ? k : new URL(k.url).pathname],
    keys: async () => [],
  };
  const self = {
    location: { origin: "https://pwa.contoh.id" },
    addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h),
    skipWaiting: () => {},
    clients: { claim: async () => {} },
    registration: { showNotification: async () => {} },
  };
  const source = readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
  vm.runInNewContext(source, { self, caches, fetch: jaringan, URL, Response, console });
  const navigasi = async (url: string) => {
    let hasil: Promise<Response> | undefined;
    handlers.fetch({
      request: { method: "GET", url, mode: "navigate" },
      respondWith: (p: Promise<Response>) => (hasil = p),
      waitUntil: () => {},
    });
    return hasil as Promise<Response>;
  };
  return { navigasi, disimpan };
}

describe("service worker: 401 akses", () => {
  it("navigasi dijawab 401 → halaman 'sesi login habis' (no-store), bukan shell dari cache, tidak disimpan", async () => {
    const { navigasi, disimpan } = muatSw(async () => new Response("akses ditolak", { status: 401 }));
    const r = await navigasi("https://pwa.contoh.id/");
    expect(r.status).toBe(401);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const html = await r.text();
    expect(html).toContain("Sesi login habis — muat ulang untuk masuk lagi");
    expect(html).toContain("location.assign('/')");
    expect(html).not.toContain("shell lama");
    expect(disimpan).toEqual([]);
  });

  it("navigasi sehat 200 → disimpan sebagai shell; luring → shell cache (perilaku lama tetap)", async () => {
    const sehat = muatSw(async () => new Response("<html>baru</html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect((await sehat.navigasi("https://pwa.contoh.id/")).status).toBe(200);
    const luring = muatSw(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await (await luring.navigasi("https://pwa.contoh.id/")).text()).toContain("shell lama");
  });
});
