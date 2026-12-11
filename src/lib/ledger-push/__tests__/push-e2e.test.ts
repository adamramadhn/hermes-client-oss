/**
 * E2E pengingat dengan jam disuntikkan: Cairn LOKAL berdata palsu + sendWebPush
 * sungguhan (VAPID uji) + layanan push tiruan HTTPS yang mendekripsi payload.
 * Dilewati kecuali semua env di bawah di-set. Tidak pernah memakai Cairn produksi.
 *
 *   HERMES_HOME=<home uji berisi vault/pwa-push-subs.json>  VAPID_PUBLIC/PRIVATE/CONTACT (uji)
 *   NODE_EXTRA_CA_CERTS=<sertifikat layanan push tiruan>
 *   CAIRN_E2E_URL=http://127.0.0.1:7421  CAIRN_E2E_TOKEN_AGENT=<token agent uji>
 *   PUSH_E2E_LOG=<log layanan push tiruan>
 */
import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { WatchConfig } from "@/lib/ledger-push/config";
import { createProcessLock } from "@/lib/ledger-push/lock";
import { fetchWaiting, watchClient } from "@/lib/ledger-push/source";
import { createStateStore } from "@/lib/ledger-push/state";
import { inQuietHours } from "@/lib/ledger-push/time";
import { newMemory, runCycle, type WatcherDeps } from "@/lib/ledger-push/watcher";
import { sendWebPush } from "@/lib/push/send";
import { listSubscriptions } from "@/lib/push/store";

const url = process.env.CAIRN_E2E_URL;
const token = process.env.CAIRN_E2E_TOKEN_AGENT;
const home = process.env.HERMES_HOME;
const pushLog = process.env.PUSH_E2E_LOG;
const run = Boolean(url && token && home && pushLog && process.env.VAPID_PRIVATE && home.includes("scratchpad"));

const H = 3_600_000;

interface Delivery {
  path: string;
  status: number;
  topic: string | null;
  payload: { title: string; message: string; tag: string; url: string };
}

describe.skipIf(!run)("e2e: pengingat dengan jam disuntikkan", () => {
  it("pengingat tiap 4 jam × 3, ditunda di jam senyap, berhenti setelah maks; payload terdekripsi hanya ID", async () => {
    expect(new URL(url!).port).not.toBe("7420");
    const vault = path.join(home!, "vault");
    for (const f of ["ledger-push-state.json", "ledger-push-status.json"]) await rm(path.join(vault, f), { force: true });
    const config: WatchConfig = {
      url: url!,
      token: token!,
      pollMs: 30_000,
      reminderEveryMs: 4 * H,
      reminderMax: 3,
      quiet: { startMin: 22 * 60, endMin: 7 * 60 },
      rateMax: 6,
      rateWindowMs: 15 * 60_000,
      batchMax: 3,
    };
    const waiting = await fetchWaiting(watchClient(config));
    expect(waiting.ok && waiting.approvals.length).toBeGreaterThan(0);
    const total = waiting.ok ? waiting.approvals.length : 0;

    let clock = Date.now();
    const logs: string[] = [];
    const deps: WatcherDeps = {
      config,
      client: watchClient(config),
      store: createStateStore(path.join(vault, "ledger-push-state.json")),
      lock: createProcessLock(path.join(vault, "ledger-push.lock")),
      statusFile: path.join(vault, "ledger-push-status.json"),
      send: (payload, opts) => sendWebPush(payload, { topic: opts.topic, log: (m) => logs.push(m) }),
      countDevices: async () => (await listSubscriptions()).length,
      now: () => new Date(clock),
      log: (m) => logs.push(m),
    };
    const mem = newMemory();
    const before = (await readFile(pushLog!, "utf8")).trim().split("\n").filter(Boolean).length;
    const deliveries = async (): Promise<Delivery[]> =>
      (await readFile(pushLog!, "utf8")).trim().split("\n").filter(Boolean).slice(before).map((l) => JSON.parse(l) as Delivery);

    // Siklus pertama: satu ringkasan untuk semua yang menunggu.
    await runCycle(deps, mem);
    const timeline: { at: string; quiet: boolean; titles: string[] }[] = [];
    // Majukan jam per 30 menit selama 30 jam; catat setiap push baru.
    for (let step = 1; step <= 60; step++) {
      clock += 30 * 60_000;
      const n = (await deliveries()).length;
      await runCycle(deps, mem);
      const fresh = (await deliveries()).slice(n);
      if (fresh.length) timeline.push({ at: new Date(clock).toISOString(), quiet: inQuietHours(new Date(clock), config.quiet), titles: fresh.map((d) => d.payload.title) });
    }
    await deps.lock.release();

    const all = await deliveries();
    const reminders = all.filter((d) => d.payload.tag === "apr-pengingat");
    // Satu ringkasan awal + 3 pengingat, tidak lebih.
    expect(all.filter((d) => d.payload.tag !== "apr-pengingat").map((d) => d.payload.title)).toEqual([`Approval baru · ${total} menunggu`]);
    expect(reminders).toHaveLength(3);
    for (const d of reminders) {
      expect(d.status).toBe(201);
      expect(d.topic).toBe("apr-pengingat");
      expect(d.payload.title).toBe(`Pengingat · ${total} approval menunggu`);
      expect(d.payload.url).toBe("/ledger");
      expect(d.payload.message).toMatch(/^APR-\d+ \((?:<1 jam|\d+ jam)\)(, APR-\d+ \((?:<1 jam|\d+ jam)\))*( \(\+\d+\))?$/);
    }
    // Tidak ada pengingat yang terkirim di jam senyap.
    expect(timeline.filter((t) => t.quiet)).toEqual([]);
    expect(logs.join("\n")).not.toContain(token!);
    console.log(JSON.stringify(timeline, null, 1));
  }, 60_000);
});
