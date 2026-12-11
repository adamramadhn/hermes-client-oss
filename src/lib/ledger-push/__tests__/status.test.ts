import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { handleLedgerRequest } from "@/lib/ledger/handler";
import { initialLoad, loadReducer, PUSH_STATUS_MAX_AGE_MS, pushStatusView, type LoadState } from "@/lib/ledger/state";
import { LEDGER_POLL_MS } from "@/hooks/use-ledger";
import type { LedgerPushStatus } from "@/lib/ledger/types";
import { watchConfigFromEnv } from "@/lib/ledger-push/config";
import { evaluateStatus, FUTURE_TOLERANCE_MS, lockNote, MENUNGGU_PUSH_ALASAN, parseHeartbeat, PROC_ALASAN, readHeartbeat, staleAfterMs, writeHeartbeat, type Heartbeat } from "@/lib/ledger-push/status";

const WATCH = "tok-agent-RAHASIA-0123456789abcdef0123456789abcdef";
const OK_CFG = watchConfigFromEnv({ CAIRN_URL: "http://127.0.0.1:7421", CAIRN_TOKEN_WATCH: WATCH } as unknown as NodeJS.ProcessEnv);
const NOW = new Date("2026-12-05T05:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const hb = (over: Partial<Heartbeat> = {}): Heartbeat => ({ versi: 1, cek: ago(10_000), sukses: ago(10_000), galat: null, menunggu: 2, perangkat: 1, gagalBeruntun: 0, ...over });
const evaluate = (over: Partial<Parameters<typeof evaluateStatus>[0]> = {}) =>
  evaluateStatus({ config: OK_CFG, vapid: true, procOk: true, heartbeat: hb(), now: NOW, ...over });

describe("evaluateStatus", () => {
  it("sehat → ok 'aktif'", () => {
    expect(evaluate()).toEqual({ fetchedAt: NOW.toISOString(), status: "ok", ringkas: "aktif", suksesTerakhir: ago(10_000), menunggu: 2 });
  });

  it.each([
    ["token watch belum di-set", { config: watchConfigFromEnv({ CAIRN_URL: "http://127.0.0.1:7421" } as unknown as NodeJS.ProcessEnv) }, "nonaktif: CAIRN_TOKEN_WATCH belum di-set"],
    ["VAPID belum ada", { vapid: false }, "nonaktif: Web Push (VAPID) belum dikonfigurasi"],
    ["belum pernah jalan", { heartbeat: null }, "pemantau belum pernah berjalan"],
    ["detak basi (macet/mati diam-diam)", { heartbeat: hb({ cek: ago(staleAfterMs(30_000) + 1) }) }, "pemantau berhenti (tidak ada detak)"],
    ["Cairn gagal lama", { heartbeat: hb({ sukses: ago(10 * 60_000), galat: "unreachable" }) }, "gagal membaca Cairn: Cairn tak terjangkau"],
    ["token ditolak", { heartbeat: hb({ sukses: null, galat: "auth" }) }, "gagal membaca Cairn: Cairn menolak CAIRN_TOKEN_WATCH (401)"],
    ["tanpa perangkat", { heartbeat: hb({ perangkat: 0 }) }, "belum ada perangkat berlangganan push"],
    ["push gagal beruntun", { heartbeat: hb({ gagalBeruntun: 3 }) }, "push gagal 3× berturut-turut"],
    ["detak rusak saat start, belum ada push sukses", { heartbeat: hb({ menungguPushSukses: true }) }, MENUNGGU_PUSH_ALASAN],
  ])("%s → down", (_label, over, ringkas) => {
    const s = evaluate(over);
    expect(s.status).toBe("down");
    expect(s.ringkas).toBe(ringkas);
    expect(JSON.stringify(s)).not.toContain(WATCH);
  });

  it("/proc proses ini tak terbaca → down dengan alasan jelas, walau detak tampak sehat", () => {
    expect(evaluate({ procOk: false })).toMatchObject({ status: "down", ringkas: PROC_ALASAN });
  });

  it("detak basi + pemegang lock tidak bisa diverifikasi → alasan menyebut PID-nya", () => {
    const s = evaluate({ heartbeat: hb({ cek: ago(10 * 60_000) }), lockNote: "lock dipegang PID 42 yang tidak bisa diverifikasi lewat /proc" });
    expect(s).toMatchObject({ status: "down", ringkas: "pemantau berhenti (tidak ada detak); lock dipegang PID 42 yang tidak bisa diverifikasi lewat /proc" });
    // Detak sehat → keterangan lock diabaikan.
    expect(evaluate({ lockNote: "x" }).status).toBe("ok");
  });

  it("lockNote: hanya untuk pemegang hidup yang waktu mulainya tak terbaca", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ledger-note-"));
    const base = path.join(dir, "ledger-push.lock");
    try {
      expect(await lockNote(base)).toBeNull(); // tidak ada lock
      await writeFile(`${base}.3`, JSON.stringify({ app: "hermes-client-ledger-push", pid: 42, start: "100", token: "t" }));
      expect(await lockNote(base, { isAlive: () => true, procStart: () => null })).toBe("lock dipegang PID 42 yang tidak bisa diverifikasi lewat /proc");
      expect(await lockNote(base, { isAlive: () => false, procStart: () => null })).toBeNull(); // mati → akan diambil alih
      expect(await lockNote(base, { isAlive: () => true, procStart: () => "100" })).toBeNull(); // terverifikasi
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("satu-dua kegagalan Cairn singkat (masih dalam 3× poll) belum dianggap down", () => {
    expect(evaluate({ heartbeat: hb({ sukses: ago(60_000), galat: "timeout" }) }).status).toBe("ok");
  });

  it("file detak di vault baru: dir 700, file 600, isi hanya kind/angka/waktu", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ledger-status-"));
    try {
      const file = path.join(dir, "vault", "ledger-push-status.json");
      await writeHeartbeat(file, hb({ galat: "auth" }));
      expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await readHeartbeat(file)).toEqual(hb({ galat: "auth" }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("file detak rusak/tidak ada → null", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ledger-status-"));
    try {
      expect(await readHeartbeat(path.join(dir, "x.json"))).toBeNull();
      await writeFile(path.join(dir, "x.json"), "{rusak");
      expect(await readHeartbeat(path.join(dir, "x.json"))).toBeNull();
      expect(parseHeartbeat(JSON.stringify({ ...hb(), galat: "<script>" }))).toBeNull();
      expect(parseHeartbeat(JSON.stringify(hb()))).toEqual(hb());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("evaluateStatus: detak bertanggal di masa depan", () => {
  const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
  it.each([
    ["cek lewat toleransi", { cek: ahead(FUTURE_TOLERANCE_MS + 1) }],
    ["sukses lewat toleransi", { sukses: ahead(FUTURE_TOLERANCE_MS + 1) }],
    ["setahun di depan (dulu terbaca 'aktif' terus)", { cek: ahead(365 * 86_400_000), sukses: ahead(365 * 86_400_000) }],
  ])("%s → down", (_label, over) => {
    expect(evaluate({ heartbeat: hb(over) })).toMatchObject({ status: "down", ringkas: "detak bertanggal di masa depan (jam sistem mundur?)" });
  });

  it("W2: `sukses` lebih dari toleransi di depan `cek` (jam mundur di tengah proses) → down", () => {
    // Detak ditulis siklus gagal SETELAH jam mundur: cek = sekarang, sukses = jam lama.
    expect(evaluate({ heartbeat: hb({ cek: ago(5_000), sukses: new Date(NOW.getTime() - 5_000 + FUTURE_TOLERANCE_MS + 1).toISOString() }) })).toMatchObject({
      status: "down",
      ringkas: "detak bertanggal di masa depan (jam sistem mundur?)",
    });
    // Siklus normal: sukses beberapa detik setelah cek (durasi siklus) tetap ok.
    expect(evaluate({ heartbeat: hb({ cek: ago(10_000), sukses: ago(2_000) }) }).status).toBe("ok");
  });

  it("selisih jam kecil (dalam toleransi) tetap ok", () => {
    expect(evaluate({ heartbeat: hb({ cek: ahead(FUTURE_TOLERANCE_MS), sukses: ahead(5_000) }) }).status).toBe("ok");
  });
});

describe("pushStatusView (/ledger)", () => {
  const loaded = (data: LedgerPushStatus | null, error: LoadState<LedgerPushStatus>["error"] = null): LoadState<LedgerPushStatus> => ({
    data,
    error,
    loading: false,
    lastOkAt: data ? data.fetchedAt : null,
  });

  it("ok → aktif + waktu cek", () => {
    const v = pushStatusView(loaded(evaluate()), NOW);
    expect(v.tone).toBe("ok");
    expect(v.text).toMatch(/^Push approval aktif · cek \d{2}[.:]\d{2} \(baru saja\)$/);
  });

  it("down → peringatan dengan alasan", () => {
    expect(pushStatusView(loaded(evaluate({ heartbeat: null })), NOW)).toEqual({
      tone: "down",
      text: "Push approval MATI: pemantau belum pernah berjalan. Approval baru tidak dikirim ke HP; cek ledger secara manual.",
    });
  });

  it("status gagal dimuat (termasuk data lama yang basi) → TIDAK pernah tampil 'aktif'", () => {
    const err = { kind: "unreachable" as const, pesan: "x" };
    expect(pushStatusView(loaded(null, err), NOW).tone).toBe("unknown");
    expect(pushStatusView(loaded(evaluate(), err), NOW).tone).toBe("unknown");
    expect(pushStatusView(initialLoad<LedgerPushStatus>(), NOW)).toEqual({ tone: "unknown", text: "Memuat status push approval…" });
  });

  it("data lebih tua dari 2× interval poll → 'unknown' (basi), bukan 'aktif'; diukur dengan jam klien saat diterima", () => {
    expect(PUSH_STATUS_MAX_AGE_MS).toBe(2 * LEDGER_POLL_MS);
    const got = NOW.getTime();
    let s = loadReducer(initialLoad<LedgerPushStatus>(), { type: "success", data: evaluate(), at: NOW.toISOString(), receivedAt: got });
    expect(pushStatusView(s, new Date(got + PUSH_STATUS_MAX_AGE_MS)).tone).toBe("ok");
    const late = pushStatusView(s, new Date(got + PUSH_STATUS_MAX_AGE_MS + 1));
    expect(late.tone).toBe("unknown");
    expect(late.text).toMatch(/^Status push approval basi \(terakhir dimuat .+\)\. Cek ledger secara manual\.$/);
    // Sedang memuat ulang (mis. kembali dari latar): tetap bukan "aktif".
    s = loadReducer(s, { type: "start" });
    expect(pushStatusView(s, new Date(got + 2 * 3_600_000))).toEqual({ tone: "unknown", text: "Memuat ulang status push approval…" });
  });

  it("jam server jauh berbeda dari HP tidak membuat status basi palsu (yang dihitung jam klien saat diterima)", () => {
    const serverSkewed = { ...evaluate(), fetchedAt: "2026-12-05T01:00:00.000Z" }; // 4 jam di belakang
    const s = loadReducer(initialLoad<LedgerPushStatus>(), { type: "success", data: serverSkewed, at: serverSkewed.fetchedAt, receivedAt: NOW.getTime() });
    expect(pushStatusView(s, new Date(NOW.getTime() + 10_000)).tone).toBe("ok");
  });

  it("'MATI' tetap merah walau datanya lama", () => {
    const s = loadReducer(initialLoad<LedgerPushStatus>(), { type: "success", data: evaluate({ heartbeat: null }), at: NOW.toISOString(), receivedAt: NOW.getTime() });
    expect(pushStatusView(s, new Date(NOW.getTime() + 3_600_000)).tone).toBe("down");
  });
});

describe("GET /api/ledger/push-status", () => {
  const DEV = { nodeEnv: "development", teamDomain: undefined, aud: undefined, ownerEmails: undefined, devBypass: "1" };
  const PROD = { nodeEnv: "production", teamDomain: "tim.cloudflareaccess.com", aud: "aud-1", ownerEmails: "owner@contoh.id", devBypass: undefined };
  const CAIRN = { url: "http://127.0.0.1:7421", token: "tok-owner-RAHASIA-0123456789abcdef0123456789abcdef" };
  const req = (method = "GET") => new Request("http://127.0.0.1:3901/api/ledger/push-status", { method });

  it("lolos akses → status lokal, tanpa memanggil Cairn", async () => {
    const fetchSpy = vi.fn();
    const status = evaluate();
    const res = await handleLedgerRequest(req(), ["push-status"], { access: DEV, cairn: CAIRN, fetch: fetchSpy, pushStatus: async () => status, log: () => {} });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual(status);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("tanpa JWT Cloudflare Access → 401, status tidak bocor", async () => {
    const pushStatus = vi.fn(async () => evaluate());
    const res = await handleLedgerRequest(req(), ["push-status"], { access: PROD, cairn: CAIRN, pushStatus, log: () => {} });
    expect(res.status).toBe(401);
    expect(pushStatus).not.toHaveBeenCalled();
  });

  it("POST → 405", async () => {
    const res = await handleLedgerRequest(req("POST"), ["push-status"], { access: DEV, cairn: CAIRN, pushStatus: async () => evaluate(), log: () => {} });
    expect(res.status).toBe(405);
  });
});

describe("GET /api/gw/health: ledgerPush hanya 'ok' | 'down'", () => {
  it.each([
    [evaluate(), "ok"],
    [evaluate({ heartbeat: null }), "down"],
  ])("status %#", async (status, expected) => {
    vi.resetModules();
    vi.doMock("@/lib/gateway/server", () => ({
      gatewayConfig: () => ({ hasToken: true }),
      fetchGatewayHealth: async () => ({ ok: true, data: { version: "1" } }),
    }));
    vi.doMock("@/lib/ledger-push/status", () => ({ currentPushStatus: async () => status }));
    const { GET } = await import("@/app/api/gw/health/route");
    const body = await (await GET()).json();
    expect(body).toEqual({ ok: true, hasToken: true, version: "1", ledgerPush: expected });
    vi.doUnmock("@/lib/gateway/server");
    vi.doUnmock("@/lib/ledger-push/status");
  });

  it("pembacaan status melempar → down, gateway tetap dijawab", async () => {
    vi.resetModules();
    vi.doMock("@/lib/gateway/server", () => ({
      gatewayConfig: () => ({ hasToken: true }),
      fetchGatewayHealth: async () => ({ ok: true, data: { version: "1" } }),
    }));
    vi.doMock("@/lib/ledger-push/status", () => ({
      currentPushStatus: async () => {
        throw new Error("x");
      },
    }));
    const { GET } = await import("@/app/api/gw/health/route");
    expect(await (await GET()).json()).toMatchObject({ ok: true, ledgerPush: "down" });
    vi.doUnmock("@/lib/gateway/server");
    vi.doUnmock("@/lib/ledger-push/status");
  });
});
