import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WatchConfig } from "@/lib/ledger-push/config";
import { createProcessLock, type LockDeps } from "@/lib/ledger-push/lock";
import { watchClient } from "@/lib/ledger-push/source";
import { createStateStore, type PushState, type StateStore } from "@/lib/ledger-push/state";
import { evaluateStatus, MENUNGGU_PUSH_ALASAN, parseHeartbeat, readHeartbeat, readStartHeartbeat, writeHeartbeat } from "@/lib/ledger-push/status";
import { bootAllowed, memoryFromHeartbeat, newMemory, nextDelayMs, runCycle, startLedgerPush, type Sender, type WatcherDeps } from "@/lib/ledger-push/watcher";
import { unknownPushEnvKeys } from "@/lib/ledger-push/config";
import type { PushPayload } from "@/lib/push/send";

const WATCH = "tok-agent-RAHASIA-0123456789abcdef0123456789abcdef";
const KARTU = "Kontrak PT Klien Rahasia senilai 2M";
const NAMA = "Klien Rahasia";
const T0 = new Date("2026-12-05T05:00:00.000Z"); // 12:00 WIB
const CONFIG: WatchConfig = {
  url: "http://127.0.0.1:7421",
  token: WATCH,
  pollMs: 30_000,
  reminderEveryMs: 4 * 3_600_000,
  reminderMax: 3,
  quiet: { startMin: 22 * 60, endMin: 7 * 60 },
  rateMax: 6,
  rateWindowMs: 15 * 60_000,
  batchMax: 3,
};

const never = <T>() => new Promise<T>(() => {});

/** Perangkat palsu: notifikasi dengan tag sama MENIMPA yang lama (perilaku showNotification). */
class Device {
  shown = new Map<string, PushPayload>();
  deliveries: PushPayload[] = [];
  receive(p: PushPayload) {
    this.deliveries.push(p);
    this.shown.set(p.tag!, p);
  }
  /** Notifikasi yang tampil untuk satu approval. */
  visibleFor(id: string) {
    return [...this.shown.values()].filter((p) => p.title.includes(id) || p.message.split(/[ ,]+/).includes(id)).length;
  }
}

interface Proc {
  pid: number;
  deps: WatcherDeps;
  mem: ReturnType<typeof newMemory>;
  logs: string[];
}

let dir: string;
let stateFile: string;
let lockFile: string;
let statusFile: string;
let rows: Record<string, unknown>[];
let device: Device;
let devices: number;
let clock: number;
let alive: Record<number, string>;
let cairnDown: boolean;
let nextPid: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ledger-watch-"));
  stateFile = path.join(dir, "vault", "ledger-push-state.json");
  lockFile = path.join(dir, "vault", "ledger-push.lock");
  statusFile = path.join(dir, "vault", "ledger-push-status.json");
  rows = [];
  device = new Device();
  devices = 1;
  clock = T0.getTime();
  alive = {};
  cairnDown = false;
  nextPid = 1000;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const row = (n: number, project = 1, status = "waiting") => ({
  id: `APR-${n}`,
  project: `PRJ-${project}`,
  task: "T-1",
  jenis: "sensitif",
  kartu: { keputusan: KARTU, proyek: NAMA },
  status,
  catatan: KARTU,
  dibuat: "2026-12-05T04:00:00.000Z",
});

const cairnFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${WATCH}`);
  expect(String(input)).toBe("http://127.0.0.1:7421/ledger/approvals?status=waiting");
  if (cairnDown) throw new TypeError("fetch failed");
  return Response.json(rows);
}) as typeof fetch;

type Hooks = { save?: (n: number, s: PushState, real: StateStore["save"]) => Promise<void>; send?: Sender };

/** Satu "proses" pemantau baru di atas file yang sama (seperti setelah restart). */
async function proc(hooks: Hooks = {}): Promise<Proc> {
  const pid = nextPid++;
  alive[pid] = String(500_000 + pid);
  await import("node:fs/promises").then((fs) => fs.mkdir(path.dirname(stateFile), { recursive: true }));
  const real = createStateStore(stateFile);
  let saves = 0;
  const store: StateStore = {
    file: real.file,
    load: real.load,
    save: (s) => {
      saves += 1;
      return hooks.save ? hooks.save(saves, s, real.save) : real.save(s);
    },
  };
  const lockDeps: LockDeps = {
    pid,
    isAlive: (p) => p in alive,
    procStart: (p) => alive[p] ?? null,
    token: () => `tok-${pid}-${Math.random()}`,
  };
  const logs: string[] = [];
  const send: Sender =
    hooks.send ??
    (async (payload) => {
      if (devices === 0) return { sent: 0, total: 0 };
      device.receive(payload);
      return { sent: devices, total: devices };
    });
  return {
    pid,
    logs,
    mem: newMemory(),
    deps: {
      config: CONFIG,
      client: watchClient(CONFIG, cairnFetch),
      store,
      lock: createProcessLock(lockFile, lockDeps),
      statusFile,
      send,
      countDevices: async () => devices,
      now: () => new Date(clock),
      log: (m) => logs.push(m),
    },
  };
}

const cycle = (p: Proc) => runCycle(p.deps, p.mem);
/** "Proses mati": PID tidak hidup lagi, promise yang macet ditinggalkan. */
const kill = (p: Proc) => {
  delete alive[p.pid];
};
const killAll = () => {
  alive = {};
};
const savedState = async (): Promise<PushState> => JSON.parse(await readFile(stateFile, "utf8"));

describe("runCycle: alur dasar", () => {
  it("satu approval = satu push, berapa pun siklusnya (dedupe per APR, tahan restart)", async () => {
    rows = [row(1)];
    let p = await proc();
    await cycle(p); // jalan pertama: 1 approval → 1 push
    for (let i = 0; i < 5; i++) {
      clock += 30_000;
      await cycle(p);
    }
    killAll();
    p = await proc();
    for (let i = 0; i < 3; i++) {
      clock += 30_000;
      await cycle(p);
    }
    expect(device.deliveries).toHaveLength(1);
    expect(device.deliveries[0]).toEqual({ title: "Approval baru · APR-1", message: "PRJ-1", url: "/ledger", tag: "apr-APR-1", priority: 4, tags: ["warning"] });
  });

  it("payload yang terkirim tidak memuat nama proyek, kartu, catatan, task, atau token; log juga tidak", async () => {
    rows = [row(1), row(2, 2)];
    const p = await proc();
    await cycle(p);
    rows.push(row(3), row(4), row(5), row(6), row(7));
    clock += 30_000;
    await cycle(p);
    const text = JSON.stringify(device.deliveries) + p.logs.join("\n") + (await readFile(stateFile, "utf8")) + (await readFile(statusFile, "utf8"));
    for (const bocor of [KARTU, NAMA, "T-1", "sensitif", WATCH, "Rahasia"]) expect(text).not.toContain(bocor);
  });

  it("jalan pertama dengan 4 approval → tepat satu ringkasan; approval berikutnya satu per satu", async () => {
    rows = [row(1), row(2), row(3), row(4)];
    const p = await proc();
    await cycle(p);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · 4 menunggu"]);
    rows.push(row(5));
    clock += 30_000;
    await cycle(p);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · 4 menunggu", "Approval baru · APR-5"]);
  });

  it("approval yang sudah decided/dibatalkan tidak pernah di-push", async () => {
    rows = [row(1, 1, "decided"), row(2, 1, "dibatalkan")];
    const p = await proc();
    await cycle(p);
    expect(device.deliveries).toEqual([]);
  });

  it("Cairn mati → state tidak disentuh, detak mencatat galat; Cairn hidup → approval yang dibuat selama mati terkirim", async () => {
    rows = [row(1)];
    const p = await proc();
    await cycle(p);
    const before = await readFile(stateFile, "utf8");
    cairnDown = true;
    rows.push(row(2));
    clock += 30_000;
    expect(await cycle(p)).toEqual({ peran: "pemilik", ok: false, galat: "unreachable" });
    expect(await readFile(stateFile, "utf8")).toBe(before);
    expect(parseHeartbeat(await readFile(statusFile, "utf8"))).toMatchObject({ galat: "unreachable", sukses: T0.toISOString() });
    cairnDown = false;
    clock += 30_000;
    await cycle(p);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · APR-1", "Approval baru · APR-2"]);
  });

  it("belum ada perangkat → tidak hilang: terkirim begitu perangkat pertama berlangganan", async () => {
    devices = 0;
    rows = [row(1)];
    const p = await proc();
    await cycle(p);
    clock += 30_000;
    await cycle(p);
    expect((await savedState()).approvals["APR-1"]).toMatchObject({ status: "antre", percobaan: 0 });
    expect(parseHeartbeat(await readFile(statusFile, "utf8"))?.perangkat).toBe(0);
    devices = 1;
    clock += 30_000;
    await cycle(p);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · APR-1"]);
  });

  it("pengirim melempar → dicatat, tidak menjatuhkan siklus, dicoba lagi dengan backoff", async () => {
    rows = [row(1)];
    let calls = 0;
    const p = await proc({
      send: async () => {
        calls += 1;
        throw new Error(`boom ${WATCH}`);
      },
    });
    const r = await cycle(p);
    expect(r).toMatchObject({ peran: "pemilik", ok: true, terkirim: 0, gagal: 1 });
    expect(p.logs.join("\n")).not.toContain(WATCH);
    expect((await savedState()).approvals["APR-1"]).toMatchObject({ status: "antre", percobaan: 1 });
    clock += 30_000;
    await cycle(p);
    expect(calls).toBe(1); // belum lewat backoff 1 menit
    clock += 60_000;
    await cycle(p);
    expect(calls).toBe(2);
  });

  it("gagal simpan niat → TIDAK mengirim apa pun (mencegah push berulang tiap siklus)", async () => {
    rows = [row(1)];
    const p = await proc({ save: async () => Promise.reject(new Error("ENOSPC")) });
    expect(await cycle(p)).toEqual({ peran: "pemilik", ok: false, galat: "state" });
    expect(device.deliveries).toEqual([]);
  });

  it("batas laju lintas siklus: kelebihan ditunda lalu terkirim, tidak dibuang", async () => {
    const p = await proc();
    await cycle(p); // state awal kosong
    for (let i = 1; i <= 9; i++) {
      rows.push(row(i));
      clock += 30_000;
      await cycle(p);
    }
    expect(device.deliveries).toHaveLength(6);
    const st = await savedState();
    expect(Object.values(st.approvals).filter((e) => e.status === "antre")).toHaveLength(3);
    clock += 15 * 60_000;
    await cycle(p);
    // 3 yang ditunda ≤ batchMax → satu per satu begitu jendela bergeser.
    expect(device.deliveries.slice(6).map((d) => d.title)).toEqual(["Approval baru · APR-7", "Approval baru · APR-8", "Approval baru · APR-9"]);
    expect(Object.values((await savedState()).approvals).every((e) => e.status === "terkirim")).toBe(true);
  });

  it("pengingat: jam senyap hanya menunda pengingat; approval baru di 23:00 WIB tetap dikirim", async () => {
    clock = new Date("2026-12-05T12:00:00.000Z").getTime(); // 19:00 WIB
    rows = [row(1)];
    const p = await proc();
    await cycle(p);
    clock = new Date("2026-12-05T16:00:00.000Z").getTime(); // 23:00 WIB: pengingat APR-1 jatuh tempo
    rows.push(row(2));
    await cycle(p);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · APR-1", "Approval baru · APR-2"]);
    clock = new Date("2026-12-06T00:00:00.000Z").getTime(); // 07:00 WIB
    await cycle(p);
    expect(device.deliveries.at(-1)).toMatchObject({ title: "Pengingat · 2 approval menunggu", tag: "apr-pengingat" });
  });
});

describe("runCycle: restart di setiap titik mengirim → kirim → terkirim", () => {
  async function scenario(rowsAt: number[], crashAt: "sebelum-niat" | "setelah-niat" | "setelah-kirim" | "setelah-terkirim") {
    rows = rowsAt.map((n) => row(n));
    // Proses "mati" tepat SAAT titik crash tercapai (bukan setelah jeda tetap: di bawah
    // beban CPU jeda tetap bisa terlalu pendek dan tes menguji titik yang salah).
    let reached!: () => void;
    const atCrash = new Promise<void>((r) => (reached = r));
    const first = await proc({
      save: (n, s, real) => {
        if (crashAt === "sebelum-niat" && n === 1) return (reached(), never());
        if (crashAt === "setelah-kirim" && n === 2) return (reached(), never());
        return real(s);
      },
      send:
        crashAt === "setelah-niat"
          ? () => (reached(), never())
          : async (payload) => {
              device.receive(payload);
              return { sent: 1, total: 1 };
            },
    });
    const running = cycle(first); // proses mati di titik crash: promise ditinggalkan
    await (crashAt === "setelah-terkirim" ? running : atCrash);
    killAll();
    clock += 30_000;
    const second = await proc();
    await cycle(second);
    clock += 30_000;
    await cycle(second);
    killAll();
    clock += 30_000;
    await cycle(await proc());
  }

  it.each(["sebelum-niat", "setelah-niat", "setelah-kirim", "setelah-terkirim"] as const)(
    "approval tunggal, mati %s → tepat satu notifikasi tampil, lalu tidak dikirim lagi",
    async (crashAt) => {
      await scenario([1], crashAt);
      expect(device.visibleFor("APR-1")).toBe(1);
      expect(device.shown.size).toBe(1);
      expect(device.deliveries.length).toBe(crashAt === "setelah-kirim" ? 2 : 1); // kirim ulang menimpa (tag sama)
      expect(new Set(device.deliveries.map((d) => d.tag))).toEqual(new Set(["apr-APR-1"]));
      expect((await savedState()).approvals["APR-1"].status).toBe("terkirim");
    }
  );

  it.each(["sebelum-niat", "setelah-niat", "setelah-kirim", "setelah-terkirim"] as const)(
    "ringkasan jalan pertama, mati %s → satu notifikasi ringkasan tampil",
    async (crashAt) => {
      await scenario([1, 2, 3, 4], crashAt);
      expect(device.shown.size).toBe(1);
      for (const id of ["APR-1", "APR-2", "APR-3", "APR-4"]) expect(device.visibleFor(id)).toBe(1);
      expect(new Set(device.deliveries.map((d) => d.tag))).toEqual(new Set(["apr-r-APR-1"]));
    }
  );

  it("mati setelah kirim, lalu satu anggota grup diputuskan → kirim ulang tetap menimpa (tag sama)", async () => {
    rows = [1, 2, 3, 4].map((n) => row(n));
    let reached!: () => void;
    const atCrash = new Promise<void>((r) => (reached = r));
    const first = await proc({
      save: (n, s, real) => (n === 2 ? (reached(), never()) : real(s)),
    });
    void cycle(first);
    await atCrash; // mati tepat setelah kirim, sebelum hasil tersimpan
    killAll();
    rows = rows.filter((r) => r.id !== "APR-1");
    clock += 30_000;
    await cycle(await proc());
    expect(device.shown.size).toBe(1);
    expect([...device.shown.values()][0]).toMatchObject({ tag: "apr-r-APR-1", message: "APR-2, APR-3, APR-4" });
  });
});

describe("runCycle: proses tunggal", () => {
  it("proses kedua (pemilik hidup) → standby, tidak membaca Cairn atau mengirim", async () => {
    rows = [row(1)];
    const a = await proc();
    const b = await proc();
    await cycle(a);
    expect(await cycle(b)).toEqual({ peran: "standby" });
    rows.push(row(2));
    clock += 30_000;
    await cycle(b);
    await cycle(a);
    expect(device.deliveries).toHaveLength(2);
  });

  it("pemilik mati mendadak → proses lain mengambil alih pada siklus berikutnya", async () => {
    rows = [row(1)];
    const a = await proc();
    const b = await proc();
    await cycle(a);
    expect(await cycle(b)).toEqual({ peran: "standby" });
    kill(a);
    rows.push(row(2));
    clock += 30_000;
    expect(await cycle(b)).toMatchObject({ peran: "pemilik", ok: true });
    expect(b.logs.some((l) => l.includes("lock basi diambil alih (pid-mati)"))).toBe(true);
    expect(device.deliveries.map((d) => d.title)).toEqual(["Approval baru · APR-1", "Approval baru · APR-2"]);
  });
});

describe("waktu dan boot", () => {
  it("nextDelayMs: poll normal, backoff s.d. 5 menit saat galat", () => {
    expect(nextDelayMs(30_000, 0)).toBe(30_000);
    expect(nextDelayMs(30_000, 1)).toBe(60_000);
    expect(nextDelayMs(30_000, 3)).toBe(240_000);
    expect(nextDelayMs(30_000, 50)).toBe(300_000);
  });

  it.each([
    [{ NEXT_RUNTIME: "nodejs" }, true],
    [{ NEXT_RUNTIME: "edge" }, false],
    [{}, false],
    [{ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-build" }, false],
    [{ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server" }, true],
  ])("bootAllowed(%j) = %s", (env, expected) => {
    expect(bootAllowed(env as unknown as NodeJS.ProcessEnv)).toBe(expected);
  });

  it("detak status: cek, sukses, menunggu, perangkat", async () => {
    rows = [row(1), row(2)];
    const p = await proc();
    await cycle(p);
    expect(parseHeartbeat(await readFile(statusFile, "utf8"))).toEqual({
      versi: 1,
      cek: T0.toISOString(),
      sukses: T0.toISOString(),
      galat: null,
      menunggu: 2,
      perangkat: 1,
      gagalBeruntun: 0,
      menungguPushSukses: false,
    });
  });
});

describe("runCycle: pemilik dicek ulang sebelum setiap aksi berefek", () => {
  /** holds() menjawab sesuai urutan; setelah habis selalu false (lock sudah pindah tangan). */
  const scriptedHolds = (p: Proc, answers: boolean[]) => {
    const real = p.deps.lock;
    let i = 0;
    p.deps.lock = { ...real, holds: async () => (i < answers.length ? answers[i++] : false) && (await real.holds()) };
  };

  it("lock lepas sebelum simpan niat → tidak menyimpan state, tidak mengirim, tidak menulis detak", async () => {
    const p = await proc();
    await cycle(p); // jalan pertama: memegang lock, state awal tersimpan
    const before = await readFile(stateFile, "utf8");
    const beat = await readFile(statusFile, "utf8");
    rows = [row(1)];
    clock += 30_000;
    scriptedHolds(p, [true]); // awal siklus: pemilik; sebelum simpan niat: bukan
    expect(await cycle(p)).toEqual({ peran: "standby" });
    expect(device.deliveries).toEqual([]);
    expect(await readFile(stateFile, "utf8")).toBe(before);
    expect(await readFile(statusFile, "utf8")).toBe(beat);
    expect(p.logs.join("\n")).toContain("lock lepas di tengah siklus");
  });

  it("lock lepas di antara dua kiriman → berhenti; pemegang baru mengirim ulang dengan tag sama (tampil sekali)", async () => {
    const p = await proc();
    await cycle(p);
    rows = [row(1), row(2)];
    clock += 30_000;
    // awal siklus, simpan niat, kirim #1: pemilik; kirim #2: bukan lagi.
    scriptedHolds(p, [true, true, true]);
    expect(await cycle(p)).toEqual({ peran: "standby" });
    expect(device.deliveries.map((d) => d.tag)).toEqual(["apr-APR-1"]);
    const mid = await savedState(); // niat tersimpan, hasil TIDAK ditulis oleh pemilik lama
    expect(mid.approvals["APR-1"].status).toBe("mengirim");
    expect(mid.approvals["APR-2"].status).toBe("mengirim");
    kill(p);
    const q = await proc();
    clock += 30_000;
    await cycle(q);
    expect((await savedState()).approvals["APR-2"].status).toBe("terkirim");
    expect(device.visibleFor("APR-1")).toBe(1);
    expect(device.visibleFor("APR-2")).toBe(1);
  });
});

describe("memoryFromHeartbeat: status gagal bertahan melewati restart", () => {
  it("gagalBeruntun dipulihkan; restart tanpa kiriman sukses tetap down", async () => {
    const cfg = { ok: true as const, config: CONFIG };
    const at = new Date(clock).toISOString();
    await import("node:fs/promises").then((fs) => fs.mkdir(path.dirname(statusFile), { recursive: true }));
    await writeHeartbeat(statusFile, { versi: 1, cek: at, sukses: at, galat: null, menunggu: 1, perangkat: 2, gagalBeruntun: 3 });
    const status = async () =>
      evaluateStatus({ config: cfg, vapid: true, procOk: true, heartbeat: await readHeartbeat(statusFile), now: new Date(clock) });
    expect((await status()).status).toBe("down");

    // "Restart": memori dibangun dari detak, seperti startLedgerPush.
    const p = await proc();
    p.mem = memoryFromHeartbeat(await readStartHeartbeat(statusFile), new Date(clock));
    expect(p.mem.gagalBeruntun).toBe(3);
    rows = [];
    clock += 30_000;
    await cycle(p); // siklus sukses tanpa kiriman apa pun
    expect((await readHeartbeat(statusFile))?.gagalBeruntun).toBe(3);
    expect((await status()).ringkas).toBe("push gagal 3× berturut-turut");

    // Kiriman yang benar-benar diterima perangkat baru menghapusnya.
    rows = [row(7)];
    clock += 30_000;
    await cycle(p);
    expect((await readHeartbeat(statusFile))?.gagalBeruntun).toBe(0);
    expect((await status()).status).toBe("ok");
  });

  it("tanpa detak sebelumnya (file tidak ada) → memori kosong", async () => {
    const prior = await readStartHeartbeat(statusFile);
    expect(prior).toEqual({ kind: "tidak-ada" });
    expect(memoryFromHeartbeat(prior, new Date(clock))).toEqual(newMemory());
  });
});

describe("memoryFromHeartbeat: detak tak tepercaya saat start tidak pernah membuat status 'ok' palsu", () => {
  const cfg = { ok: true as const, config: CONFIG };
  const status = async () =>
    evaluateStatus({ config: cfg, vapid: true, procOk: true, heartbeat: await readHeartbeat(statusFile), now: new Date(clock) });
  const restart = async () => {
    const p = await proc();
    p.mem = memoryFromHeartbeat(await readStartHeartbeat(statusFile), new Date(clock));
    return p;
  };

  it("B1: jam mundur 10 menit, restart, Cairn mati terus → down di setiap detik 0–900 (dulu 'ok' di 540–720)", async () => {
    await mkdir(path.dirname(statusFile), { recursive: true });
    const at = new Date(clock).toISOString();
    await writeHeartbeat(statusFile, { versi: 1, cek: at, sukses: at, galat: null, menunggu: 0, perangkat: 1, gagalBeruntun: 0 });
    clock -= 10 * 60_000; // jam sistem mundur
    const p = await restart();
    expect(p.mem.sukses).toBeNull();
    cairnDown = true;
    const seen: string[] = [];
    for (let t = 0; t <= 900; t += 30) {
      await cycle(p);
      for (let dt = 0; dt < 30; dt += 5) {
        const s = await status();
        seen.push(s.status);
        expect(s.status, `detik ${t + dt}: ${s.ringkas}`).toBe("down");
        clock += 5_000;
      }
    }
    expect(seen.length).toBeGreaterThan(150);
  });

  it("W2: jam mundur 10 menit TANPA restart, Cairn mati terus → down di setiap detik 0–900 (dulu 'ok' di ~510–690)", async () => {
    const p = await proc();
    rows = [];
    for (let i = 0; i < 3; i++) {
      await cycle(p);
      clock += 30_000;
    }
    expect((await status()).status).toBe("ok");
    clock -= 10 * 60_000; // jam sistem mundur; proses tetap hidup (memori tidak dimuat ulang)
    cairnDown = true;
    const seen: string[] = [];
    for (let t = 0; t <= 900; t += 30) {
      await cycle(p);
      for (let dt = 0; dt < 30; dt += 5) {
        const s = await status();
        seen.push(s.status);
        expect(s.status, `detik ${t + dt}: ${s.ringkas}`).toBe("down");
        clock += 5_000;
      }
    }
    expect(seen.length).toBeGreaterThan(150);
    expect(p.mem.sukses).toBeNull();
    // Cairn hidup lagi → satu siklus sukses langsung "ok" (tidak macet down).
    cairnDown = false;
    await cycle(p);
    expect((await status()).status).toBe("ok");
  });

  it("B1: hanya `sukses` di masa depan (cek wajar) juga dibuang; selisih ≤ 60 dtk dipertahankan", async () => {
    const now = new Date(clock);
    const iso = (ms: number) => new Date(clock + ms).toISOString();
    const base = { versi: 1 as const, galat: null, menunggu: 1, perangkat: 1, gagalBeruntun: 0 };
    expect(memoryFromHeartbeat({ kind: "ok", hb: { ...base, cek: iso(-5_000), sukses: iso(61_000) } }, now).sukses).toBeNull();
    expect(memoryFromHeartbeat({ kind: "ok", hb: { ...base, cek: iso(61_000), sukses: iso(-5_000) } }, now).sukses).toBeNull();
    expect(memoryFromHeartbeat({ kind: "ok", hb: { ...base, cek: iso(60_000), sukses: iso(30_000) } }, now).sukses).toBe(iso(30_000));
  });

  it.each([
    ["kosong", ""],
    ["terpotong", '{"versi":1,"cek":"2026-12-05T05:00:00.000Z","suk'],
    ["JSON valid tapi isi salah", '{"versi":1,"cek":"bukan-waktu"}'],
    ["sampah", "\u0000\u0000"],
  ])("B2: detak %s saat start → down sampai satu push SUKSES, bukan setelah poll sukses", async (_label, text) => {
    await mkdir(path.dirname(statusFile), { recursive: true });
    await writeFile(statusFile, text);
    expect(await readStartHeartbeat(statusFile)).toEqual({ kind: "rusak" });
    let p = await restart();
    expect(p.mem.menungguPushSukses).toBe(true);

    // Poll sukses tanpa kiriman: tetap down.
    rows = [];
    for (let i = 0; i < 3; i++) {
      await cycle(p);
      expect(await status()).toMatchObject({ status: "down", ringkas: MENUNGGU_PUSH_ALASAN });
      clock += 30_000;
    }
    // Restart lagi sebelum ada push sukses: tanda ikut tersimpan di detak.
    kill(p);
    p = await restart();
    expect(await cycle(p)).toMatchObject({ peran: "pemilik", ok: true });
    expect((await status()).ringkas).toBe(MENUNGGU_PUSH_ALASAN);

    // Kiriman yang ditolak semua perangkat: tetap down.
    rows = [row(1)];
    p.deps.send = async () => ({ sent: 0, total: 1 });
    clock += 30_000;
    await cycle(p);
    expect((await status()).status).toBe("down");
    expect((await readHeartbeat(statusFile))?.menungguPushSukses).toBe(true);

    // Satu push benar-benar diterima → ok.
    p.deps.send = async (payload) => {
      device.receive(payload);
      return { sent: 1, total: 1 };
    };
    rows = [row(1), row(2)];
    clock += 30_000;
    const r = await cycle(p);
    expect(r, JSON.stringify({ r, logs: p.logs, st: await savedState() })).toMatchObject({ terkirim: 1 });
    expect(device.deliveries.length).toBeGreaterThan(0);
    expect((await readHeartbeat(statusFile))?.menungguPushSukses).toBe(false);
    expect((await status()).status).toBe("ok");
  });

  it("B2: detak tak terbaca selain ENOENT (mis. direktori) → rusak", async () => {
    await mkdir(statusFile, { recursive: true });
    expect(await readStartHeartbeat(statusFile)).toEqual({ kind: "rusak" });
  });
});

describe("kunci env CAIRN_PUSH_* tidak dikenal", () => {
  it("unknownPushEnvKeys: hanya nama, terurut; kunci dikenal dan awalan lain diabaikan", () => {
    expect(
      unknownPushEnvKeys({
        CAIRN_PUSH_QUIET_HOUR: "off",
        CAIRN_PUSH_POLL_SECOND: "5",
        CAIRN_PUSH_QUIET_HOURS: "off",
        CAIRN_PUSH_BATCH_MAX: "3",
        CAIRN_TOKEN_WATCH: WATCH,
        CAIRN_PUSHX: "1",
      } as unknown as NodeJS.ProcessEnv)
    ).toEqual(["CAIRN_PUSH_POLL_SECOND", "CAIRN_PUSH_QUIET_HOUR"]);
  });

  it("startLedgerPush memperingatkan di log (nama kunci saja, tanpa nilai), lalu tetap menilai konfigurasi", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      startLedgerPush({ NEXT_RUNTIME: "nodejs", CAIRN_PUSH_QUIET_HOUR: "nilai-rahasia-xyz" } as unknown as NodeJS.ProcessEnv);
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain("[ledger-push] peringatan: kunci env tidak dikenal diabaikan (salah ketik?): CAIRN_PUSH_QUIET_HOUR");
      expect(lines).toContain("[ledger-push] nonaktif: CAIRN_TOKEN_WATCH belum di-set");
      expect(lines.join("\n")).not.toContain("nilai-rahasia-xyz");
    } finally {
      warn.mockRestore();
    }
  });
});
