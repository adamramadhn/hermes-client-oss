import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchLedgerOverview, postLedgerDecision } from "@/lib/ledger/client";
import { createSharedLoad } from "@/lib/ledger/shared-load";
import {
  canDecide,
  formatLastOk,
  initialLoad,
  isStale,
  loadReducer,
  showNothingWaiting,
  summaryChip,
  type LoadState,
} from "@/lib/ledger/state";
import type { CairnPending, CairnQueueItem, CairnTask, LedgerOverview, LedgerSummary } from "@/lib/ledger/types";
import { compareUrl, groupPending, queueRows } from "@/lib/ledger/view";

const overview = (approvals: number): LedgerOverview => ({
  fetchedAt: "2026-12-04T10:00:00.000Z",
  projects: [],
  tasks: [],
  approvals: Array.from({ length: approvals }, (_, i) => ({
    id: `APR-${i + 1}`,
    project: "PRJ-1",
    task: null,
    jenis: "spec" as const,
    kartu: {},
    status: "waiting" as const,
    keputusan: null,
    catatan: null,
    pending: null,
    gerbang: null,
    dibuat: "x",
  })),
  digests: {},
  pending: { ok: true, data: [] },
  queue: { ok: true, data: [] },
});

const down = { kind: "unreachable" as const, pesan: "Cairn tidak terjangkau" };

describe("state pemuatan", () => {
  it("awal: memuat, tanpa teks kosong, tanpa keputusan", () => {
    const s = initialLoad<LedgerOverview>();
    expect(showNothingWaiting(s)).toBe(false);
    expect(canDecide(s)).toBe(false);
  });

  it("gagal sebelum pernah sukses: error, tanpa data, tanpa teks kosong", () => {
    const s = loadReducer(initialLoad<LedgerOverview>(), { type: "failure", error: down });
    expect(s).toMatchObject({ data: null, error: down, loading: false, lastOkAt: null });
    expect(showNothingWaiting(s)).toBe(false);
    expect(isStale(s)).toBe(false);
  });

  it("sukses kosong → baru boleh 'tidak ada yang menunggu'", () => {
    const s = loadReducer(initialLoad<LedgerOverview>(), { type: "success", data: overview(0), at: "2026-12-04T10:00:00.000Z" });
    expect(showNothingWaiting(s)).toBe(true);
    expect(canDecide(s)).toBe(true);
    expect(s.lastOkAt).toBe("2026-12-04T10:00:00.000Z");
  });

  it("gagal setelah sukses: data dipertahankan, basi, keputusan nonaktif, teks kosong disembunyikan", () => {
    let s: LoadState<LedgerOverview> = loadReducer(initialLoad<LedgerOverview>(), {
      type: "success",
      data: overview(0),
      at: "2026-12-04T10:00:00.000Z",
    });
    s = loadReducer(s, { type: "start" });
    s = loadReducer(s, { type: "failure", error: down });
    expect(s.data?.approvals).toEqual([]);
    expect(s.lastOkAt).toBe("2026-12-04T10:00:00.000Z");
    expect(isStale(s)).toBe(true);
    expect(canDecide(s)).toBe(false);
    expect(showNothingWaiting(s)).toBe(false);
    // Pulih
    s = loadReducer(s, { type: "success", data: overview(2), at: "2026-12-04T10:01:00.000Z" });
    expect(isStale(s)).toBe(false);
    expect(canDecide(s)).toBe(true);
  });

  it("chip beranda: error tidak pernah menjadi 0", () => {
    const ok = (n: number): LoadState<LedgerSummary> => ({
      data: { fetchedAt: "x", waiting: n },
      lastOkAt: "x",
      error: null,
      loading: false,
    });
    expect(summaryChip(ok(3))).toEqual({ tone: "attention", text: "Menunggu keputusan 3", count: 3 });
    expect(summaryChip(ok(0))).toEqual({ tone: "zero", text: "Menunggu keputusan 0", count: 0 });
    expect(summaryChip({ ...ok(0), error: down })).toEqual({ tone: "error", text: "Ledger tak terjangkau" });
    expect(summaryChip(initialLoad())).toMatchObject({ tone: "loading" });
  });

  it("formatLastOk", () => {
    const at = "2026-12-04T10:00:00.000Z";
    expect(formatLastOk(at, new Date("2026-12-04T10:00:20.000Z"))).toMatch(/\(baru saja\)$/);
    expect(formatLastOk(at, new Date("2026-12-04T10:03:00.000Z"))).toMatch(/\(3 mnt lalu\)$/);
    expect(formatLastOk(at, new Date("2026-12-04T12:10:00.000Z"))).toMatch(/\(2 jam lalu\)$/);
    expect(formatLastOk(null, new Date())).toBeNull();
  });
});

// ── view ────────────────────────────────────────────────────────────────────

const task = (id: string, judul: string, depends_on: string[] = [], status: CairnTask["status"] = "review"): CairnTask => ({
  id,
  project: "PRJ-1",
  judul,
  repo: "a/b",
  status,
  alasan_blocked: [],
  depends_on,
});
const pnd = (id: string, blocking_for: string, waivers: CairnPending["waivers"] = [], project = "PRJ-1"): CairnPending => ({
  id,
  project,
  task_asal: "T-1",
  judul: id,
  alasan: "-",
  blocking_for,
  status: "open",
  waivers,
  dibuat: "x",
});
const q = (taskId: string, status: CairnQueueItem["status"], urutan: number, depends_on: string[] = [], repo = "adamramadhn/kerangka-api"): CairnQueueItem => ({
  task: taskId,
  project: "PRJ-1",
  repo,
  branch: `feat/${taskId.toLowerCase()}`,
  base: "main",
  status,
  halted_by: null,
  alasan: null,
  depends_on,
  urutan,
});

describe("groupPending", () => {
  it("mengelompokkan per proyek dengan penanda blocking_for dan waiver", () => {
    const groups = groupPending(
      [
        pnd("PND-10", "none", [], "PRJ-2"),
        pnd("PND-2", "task:T-5", ["task"]),
        pnd("PND-1", "rilis"),
        pnd("PND-4", "rilis", ["rilis"]),
        pnd("PND-3", "task:T-5"),
        { ...pnd("PND-9", "rilis"), status: "resolved" },
      ],
      [
        { id: "PRJ-1", nama: "Kerangka", tujuan: "", repo: null },
        { id: "PRJ-2", nama: "Laporan", tujuan: "", repo: null },
      ],
      [task("T-5", "Audit log")]
    );
    expect(groups.map((g) => [g.nama, g.rows.map((r) => r.pending.id)])).toEqual([
      ["Kerangka", ["PND-1", "PND-2", "PND-3", "PND-4"]],
      ["Laporan", ["PND-10"]],
    ]);
    const [p1, p2, p3, p4] = groups[0].rows;
    expect(p1).toMatchObject({ mark: { kind: "rilis", waived: false }, holdsRelease: true });
    expect(p2).toMatchObject({ mark: { kind: "task", task: "T-5", taskJudul: "Audit log", waivedTask: true }, holdsRelease: true });
    expect(p3.mark).toMatchObject({ kind: "task", waivedTask: false });
    expect(p4).toMatchObject({ mark: { kind: "rilis", waived: true }, holdsRelease: false });
    expect(groups[1].rows[0]).toMatchObject({ mark: { kind: "none" }, holdsRelease: false });
  });
});

describe("queueRows", () => {
  it("urut antrean, tanpa merged, dengan rantai dependensi transitif", () => {
    const rows = queueRows(
      [q("T-1", "merged", 1), q("T-3", "halted", 2), q("T-2", "ready", 3, ["T-1"]), q("T-4", "halted", 4, ["T-3"]), q("T-6", "waiting", 5, ["T-4", "T-2"])],
      [task("T-1", "Login"), task("T-2", "Layar"), task("T-3", "Tabel"), task("T-4", "Seed", ["T-3"]), task("T-6", "Laporan")]
    );
    expect(rows.map((r) => r.item.task)).toEqual(["T-3", "T-2", "T-4", "T-6"]);
    expect(rows[1].chain).toEqual([{ task: "T-1", judul: "Login", status: "merged", inQueue: true }]);
    expect(rows[3].chain.map((c) => `${c.task}:${c.status}`)).toEqual(["T-1:merged", "T-3:halted", "T-2:ready", "T-4:halted"]);
  });

  it("dependensi di luar antrean memakai status task; siklus tidak menggantung", () => {
    const rows = queueRows(
      [q("T-2", "waiting", 1, ["T-1"])],
      [task("T-1", "A", ["T-2"], "build"), task("T-2", "B", ["T-1"])]
    );
    expect(rows[0].chain).toEqual([{ task: "T-1", judul: "A", status: "build", inQueue: false }]);
  });
});

describe("compareUrl", () => {
  it("hanya untuk repo owner/nama", () => {
    expect(compareUrl("adamramadhn/kerangka-api", "main", "feat/login")).toBe(
      "https://github.com/adamramadhn/kerangka-api/compare/main...feat/login"
    );
    expect(compareUrl("internal-reports", "main", "x")).toBeNull();
    expect(compareUrl("a/b/c", "main", "x")).toBeNull();
    expect(compareUrl("../x", "main", "x")).toBeNull();
    expect(compareUrl("a/b", "main", "feat/#1 ?q")).toBe("https://github.com/a/b/compare/main...feat/%231%20%3Fq");
  });
});

// ── klien browser ───────────────────────────────────────────────────────────

describe("klien /api/ledger", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("error proxy diteruskan apa adanya, tanpa mock", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: { kind: "auth", pesan: "Cairn menolak token owner (401)." } }, { status: 502 }));
    expect(await fetchLedgerOverview()).toEqual({ ok: false, error: { kind: "auth", pesan: "Cairn menolak token owner (401)." } });
  });

  it("jaringan putus → unreachable; body HTML → upstream", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    expect((await fetchLedgerOverview()).ok).toBe(false);
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 504 }));
    const r = await fetchLedgerOverview();
    expect(r).toEqual({ ok: false, error: { kind: "upstream", pesan: "Respons server tidak terbaca (HTTP 504)" } });
  });

  it("keputusan mengirim JSON dan Idempotency-Key", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(init);
      return Response.json({ approval: {}, replayed: false });
    });
    await postLedgerDecision("APR-3", { keputusan: "tolak", catatan: "tidak" }, "hc-kunci-1");
    const h = new Headers(seen[0].headers);
    expect(seen[0].method).toBe("POST");
    expect(h.get("idempotency-key")).toBe("hc-kunci-1");
    expect(h.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(seen[0].body))).toEqual({ keputusan: "tolak", catatan: "tidak" });
  });
});

describe("createSharedLoad", () => {
  it("pemakai bersamaan berbagi satu request; batal bila semua lepas", async () => {
    let calls = 0;
    let lastSignal: AbortSignal | null = null;
    const acquire = createSharedLoad(async (signal) => {
      calls += 1;
      lastSignal = signal;
      return new Promise<number>(() => {});
    }, 10_000);
    const a = acquire();
    const b = acquire();
    expect(calls).toBe(1);
    a.release();
    expect(lastSignal!.aborted).toBe(false);
    b.release();
    expect(lastSignal!.aborted).toBe(true);
    acquire();
    expect(calls).toBe(2);
  });
});
