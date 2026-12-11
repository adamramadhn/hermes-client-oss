/**
 * KHUSUS SERVER. Pemantau approval Cairn → Web Push.
 *
 * Satu siklus (runCycle):
 *   lock → muat state → GET waiting → reconcile → planCycle
 *   → [masih pemilik?] SIMPAN niat ("mengirim" + tag)  ← gagal simpan = tidak mengirim apa pun
 *   → [masih pemilik?] kirim, per push (tag + Topic sama per grup)
 *   → [masih pemilik?] SIMPAN hasil ("terkirim" / antre + backoff)
 *   → tulis detak status.
 * "Masih pemilik?" = lock.holds() tepat sebelum setiap aksi yang berefek. Kehilangan
 * lock di tengah siklus → berhenti tanpa menulis apa pun lagi (state dan detak milik
 * pemegang baru); niat "mengirim" yang sudah tersimpan dikirim ulang olehnya dengan
 * tag yang sama.
 * Proses mati di titik mana pun: siklus berikutnya mengirim ulang paling banyak
 * sekali dengan tag yang sama, sehingga di perangkat notifikasi tertimpa, tidak
 * tampil dua. Cairn gagal → state tidak disentuh (tidak ada yang hilang).
 *
 * Tidak pernah melempar ke pemanggil; log tanpa token, payload, atau kartu.
 */
import type { CairnClient } from "@/lib/ledger/upstream";
import { unknownPushEnvKeys, watchConfigFromEnv, type WatchConfig } from "@/lib/ledger-push/config";
import { createProcessLock, readProcStart, type ProcessLock } from "@/lib/ledger-push/lock";
import { assertSafePayload } from "@/lib/ledger-push/payload";
import { applyResult, planCycle, reconcile, type SendOutcome } from "@/lib/ledger-push/plan";
import { fetchWaiting, watchClient } from "@/lib/ledger-push/source";
import { createStateStore, defaultStateFile, type PushState, type StateStore } from "@/lib/ledger-push/state";
import { defaultLockBase, defaultStatusFile, isAhead, PROC_ALASAN, readStartHeartbeat, writeHeartbeat, type Heartbeat, type StartHeartbeat } from "@/lib/ledger-push/status";
import { systemClock, type Clock } from "@/lib/ledger-push/time";
import type { PushPayload } from "@/lib/push/send";

export type Sender = (payload: PushPayload, opts: { topic: string }) => Promise<SendOutcome>;

export interface WatcherDeps {
  config: WatchConfig;
  client: CairnClient;
  store: StateStore;
  lock: ProcessLock;
  statusFile: string;
  send: Sender;
  countDevices: () => Promise<number>;
  now: Clock;
  log: (message: string) => void;
}

export type CycleReport =
  | { peran: "standby" }
  | { peran: "pemilik"; ok: false; galat: string }
  | { peran: "pemilik"; ok: true; menunggu: number; terkirim: number; gagal: number; ditunda: number; pengingatDitunda: number };

/** Status lintas siklus di memori; diisi dari file detak saat start agar `sukses` tidak hilang saat restart. */
export interface WatcherMemory {
  sukses: string | null;
  menunggu: number | null;
  gagalBeruntun: number;
  perangkat: number;
  /** Status down sampai satu push diterima perangkat (detak saat start rusak). */
  menungguPushSukses: boolean;
}

export const newMemory = (): WatcherMemory => ({ sukses: null, menunggu: null, gagalBeruntun: 0, perangkat: 0, menungguPushSukses: false });

/**
 * Memori awal dari detak sebelumnya (saat start/restart).
 * - `gagalBeruntun` ikut dipulihkan: tanpa itu restart menghapus status "push gagal N×"
 *   menjadi "aktif" padahal perangkat masih menolak.
 * - `sukses` DIBUANG bila `sukses` atau `cek` lebih dari FUTURE_TOLERANCE_MS di depan `now`
 *   (jam mundur, file dari mesin lain): tanpa itu `sukses` lama terbawa ke setiap detak
 *   baru dan terbaca segar begitu jam menyusul, walau Cairn mati terus. Jam yang mundur
 *   SELAGI proses hidup ditangani runCycle (cek yang sama di setiap siklus).
 * - Detak rusak/terpotong/kosong → `menungguPushSukses`: down sampai satu push sukses,
 *   bukan "aktif" setelah satu siklus poll sukses.
 */
export function memoryFromHeartbeat(prior: StartHeartbeat, now: Date): WatcherMemory {
  const mem = newMemory();
  if (prior.kind === "rusak") mem.menungguPushSukses = true;
  if (prior.kind !== "ok") return mem;
  const hb = prior.hb;
  const untrusted = isAhead(hb.cek, now) || isAhead(hb.sukses, now);
  Object.assign(mem, {
    sukses: untrusted ? null : hb.sukses,
    menunggu: hb.menunggu,
    perangkat: hb.perangkat,
    gagalBeruntun: hb.gagalBeruntun,
    menungguPushSukses: hb.menungguPushSukses === true,
  });
  return mem;
}

async function beat(deps: WatcherDeps, mem: WatcherMemory, cek: Date, galat: Heartbeat["galat"]): Promise<void> {
  const hb: Heartbeat = {
    versi: 1,
    cek: cek.toISOString(),
    sukses: mem.sukses,
    galat,
    menunggu: mem.menunggu,
    perangkat: mem.perangkat,
    gagalBeruntun: mem.gagalBeruntun,
    menungguPushSukses: mem.menungguPushSukses,
  };
  await writeHeartbeat(deps.statusFile, hb).catch(() => deps.log("[ledger-push] detak status gagal ditulis"));
}

export async function runCycle(deps: WatcherDeps, mem: WatcherMemory): Promise<CycleReport> {
  const { log } = deps;
  const started = deps.now();
  // Jam mundur selagi proses hidup: `sukses` di memori ada di masa depan dan, tanpa ini,
  // terbawa ke setiap detak lalu terbaca segar begitu jam menyusul walau Cairn mati terus.
  // Dibuang di SETIAP siklus (bukan hanya saat start). Ketat (> started, tanpa toleransi):
  // siklus sukses berikutnya langsung mengisinya lagi, jadi tidak ada status down palsu.
  if (mem.sukses !== null && Date.parse(mem.sukses) > started.getTime()) {
    log("[ledger-push] jam sistem mundur melewati sukses terakhir; sukses terakhir dibuang");
    mem.sukses = null;
  }

  let owner = false;
  try {
    owner = (await deps.lock.holds()) || (await deps.lock.acquire());
  } catch {
    log("[ledger-push] lockfile tidak bisa dibaca/ditulis");
  }
  if (!owner) return { peran: "standby" };
  const takeover = deps.lock.lastTakeover();
  if (takeover) log(`[ledger-push] lock basi diambil alih (${takeover})`);

  /** Pemilik dicek ulang tepat sebelum setiap aksi yang berefek (simpan state, kirim, detak). */
  const stillOwner = async (): Promise<boolean> => {
    try {
      if (await deps.lock.holds()) return true;
    } catch {
      /* tak terbaca = bukan pemilik */
    }
    log("[ledger-push] lock lepas di tengah siklus; berhenti tanpa menulis/mengirim");
    return false;
  };

  const fail = async (galat: NonNullable<Heartbeat["galat"]>): Promise<CycleReport> => {
    await beat(deps, mem, started, galat);
    return { peran: "pemilik", ok: false, galat };
  };

  let prev: PushState | null;
  try {
    const loaded = await deps.store.load();
    if (loaded.rusak) log("[ledger-push] file state rusak dipindah ke .rusak-*; mulai ulang dengan ringkasan");
    prev = loaded.state;
  } catch {
    log("[ledger-push] file state tidak terbaca");
    return fail("state");
  }

  const waiting = await fetchWaiting(deps.client);
  if (!waiting.ok) {
    log(`[ledger-push] gagal membaca Cairn: ${waiting.error.kind}`);
    return fail(waiting.error.kind);
  }
  if (waiting.dibuang > 0) log(`[ledger-push] ${waiting.dibuang} baris approval tak terduga dibuang`);

  const now = deps.now();
  const plan = planCycle(reconcile(prev, waiting.approvals, now).state, now, deps.config);
  if (!(await stillOwner())) return { peran: "standby" };
  try {
    await deps.store.save(plan.state); // niat kirim tercatat SEBELUM mengirim
  } catch {
    log("[ledger-push] state gagal disimpan; tidak mengirim apa pun siklus ini");
    return fail("state");
  }

  mem.sukses = now.toISOString();
  mem.menunggu = waiting.approvals.length;
  mem.perangkat = await deps.countDevices().catch(() => 0);

  let state = plan.state;
  let terkirim = 0;
  let gagal = 0;
  for (const push of plan.pushes) {
    let outcome: SendOutcome;
    try {
      assertSafePayload(push.payload);
    } catch (e) {
      // Hanya pesan tetap milik assertSafePayload yang dicatat; selain itu teks generik.
      const why = e instanceof Error && /^payload push ditolak: [a-z ]{1,40}$/.test(e.message) ? e.message : "payload push ditolak";
      log(`[ledger-push] ${push.kind} ${push.ids.length} approval tidak dikirim: ${why}`);
      state = applyResult(state, push, { sent: 0, total: -1 }, deps.now());
      gagal += 1;
      continue;
    }
    if (!(await stillOwner())) return { peran: "standby" };
    try {
      outcome = await deps.send(push.payload, { topic: push.payload.tag });
    } catch {
      // Pesan galat pengirim TIDAK dicatat: bisa memuat endpoint atau data lain.
      log(`[ledger-push] ${push.kind} ${push.ids.length} approval: pengirim melempar galat`);
      outcome = { sent: 0, total: -1 };
    }
    if (outcome.sent > 0) {
      terkirim += 1;
      mem.gagalBeruntun = 0;
      mem.menungguPushSukses = false;
    } else if (outcome.total !== 0) {
      gagal += 1;
      mem.gagalBeruntun += 1;
      log(`[ledger-push] ${push.kind} ${push.ids.join(",")} tidak diterima perangkat mana pun`);
    }
    if (outcome.total >= 0) mem.perangkat = outcome.total;
    state = applyResult(state, push, outcome, deps.now());
  }
  if (plan.pushes.length > 0) {
    if (!(await stillOwner())) return { peran: "standby" };
    try {
      await deps.store.save(state);
    } catch {
      // Entri tetap "mengirim" di disk → siklus berikut mengirim ulang dengan tag sama.
      log("[ledger-push] hasil kirim gagal disimpan; akan dikirim ulang dengan tag yang sama");
    }
  }
  if (plan.ditunda > 0) log(`[ledger-push] ${plan.ditunda} approval baru ditunda (batas laju)`);
  await beat(deps, mem, started, null);
  return { peran: "pemilik", ok: true, menunggu: waiting.approvals.length, terkirim, gagal, ditunda: plan.ditunda, pengingatDitunda: plan.pengingatDitunda };
}

/** Jeda ke siklus berikutnya: poll normal, atau backoff eksponensial s.d. 5 menit saat Cairn/state gagal. */
export function nextDelayMs(pollMs: number, consecutiveErrors: number): number {
  if (consecutiveErrors <= 0) return pollMs;
  return Math.min(pollMs * 2 ** Math.min(consecutiveErrors, 10), 300_000);
}

/** Pemantau hanya boleh jalan di runtime Node server, bukan edge dan bukan saat `next build`. */
export function bootAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NEXT_RUNTIME === "nodejs" && env.NEXT_PHASE !== "phase-production-build";
}

const g = globalThis as typeof globalThis & { __hermesLedgerPush?: { stop: () => void } };

/**
 * Menyalakan pemantau (sekali per proses; antarproses dijaga lockfile). Konfigurasi
 * tidak valid → log satu baris dan tidak jalan (status /ledger & health = down).
 */
export function startLedgerPush(env: NodeJS.ProcessEnv = process.env): void {
  if (g.__hermesLedgerPush || !bootAllowed(env)) return;
  const log = (m: string) => console.warn(m);
  const unknown = unknownPushEnvKeys(env);
  if (unknown.length > 0) log(`[ledger-push] peringatan: kunci env tidak dikenal diabaikan (salah ketik?): ${unknown.join(", ")}`);
  const cfg = watchConfigFromEnv(env);
  if (!cfg.ok) {
    log(`[ledger-push] nonaktif: ${cfg.alasan}`);
    return;
  }
  // Tanpa waktu mulai proses, PID yang dipakai ulang tidak bisa dideteksi: lock proses
  // tunggal tidak bisa dijamin → tidak jalan (status /ledger & health = down + alasan).
  if (readProcStart(process.pid) === null) {
    log(`[ledger-push] ${PROC_ALASAN}`);
    return;
  }
  // Penanda sinkron: panggilan kedua di proses yang sama berhenti di sini.
  const handle = { stop: () => {} };
  g.__hermesLedgerPush = handle;
  void (async () => {
    const [{ sendWebPush, webPushConfig }, { listSubscriptions }] = await Promise.all([
      import("@/lib/push/send"),
      import("@/lib/push/store"),
    ]);
    if (!webPushConfig().enabled) {
      log("[ledger-push] nonaktif: Web Push (VAPID) belum dikonfigurasi");
      return;
    }
    const stateFile = defaultStateFile(env);
    const deps: WatcherDeps = {
      config: cfg.config,
      client: watchClient(cfg.config),
      store: createStateStore(stateFile),
      lock: createProcessLock(defaultLockBase(env)),
      statusFile: defaultStatusFile(env),
      send: (payload, opts) => sendWebPush(payload, { topic: opts.topic, log }),
      countDevices: async () => (await listSubscriptions()).length,
      now: systemClock,
      log,
    };
    const prior = await readStartHeartbeat(deps.statusFile);
    if (prior.kind === "rusak") log("[ledger-push] detak status rusak saat start; status down sampai satu push sukses");
    const mem = memoryFromHeartbeat(prior, deps.now());

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let errors = 0;
    let role: CycleReport["peran"] | null = null;
    const tick = async () => {
      try {
        const r = await runCycle(deps, mem);
        if (r.peran !== role) {
          role = r.peran;
          log(r.peran === "pemilik" ? "[ledger-push] pemantau aktif (pemegang lock)" : "[ledger-push] pemantau siaga: lock dipegang proses lain");
        }
        errors = r.peran === "pemilik" && !r.ok ? errors + 1 : 0;
      } catch {
        errors += 1;
        log("[ledger-push] siklus gagal tak terduga");
      }
      if (!stopped) {
        timer = setTimeout(() => void tick(), nextDelayMs(cfg.config.pollMs, errors));
        timer.unref?.();
      }
    };
    const onExit = () => deps.lock.releaseSync();
    process.once("exit", onExit);
    handle.stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      process.off("exit", onExit);
      void deps.lock.release();
    };
    void tick();
  })().catch(() => log("[ledger-push] gagal dinyalakan"));
}
