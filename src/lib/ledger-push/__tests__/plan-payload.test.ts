import { describe, expect, it } from "vitest";

import type { WatchConfig } from "@/lib/ledger-push/config";
import {
  assertSafePayload,
  groupTag,
  newApprovalPayload,
  reminderPayload,
  summaryPayload,
} from "@/lib/ledger-push/payload";
import { applyResult, planCycle, reconcile, RETRY_BACKOFF_MS } from "@/lib/ledger-push/plan";
import type { WaitingApproval } from "@/lib/ledger-push/source";
import type { ApprovalEntry, PushState } from "@/lib/ledger-push/state";
import { ageLabel, inQuietHours, wibMinuteOfDay } from "@/lib/ledger-push/time";

const QUIET = { startMin: 22 * 60, endMin: 7 * 60 };
const CFG: Pick<WatchConfig, "rateMax" | "rateWindowMs" | "batchMax" | "reminderEveryMs" | "reminderMax" | "quiet"> = {
  rateMax: 6,
  rateWindowMs: 15 * 60_000,
  batchMax: 3,
  reminderEveryMs: 4 * 3_600_000,
  reminderMax: 3,
  quiet: QUIET,
};
/** Jam WIB → Date (UTC+7). */
const wib = (iso: string) => new Date(`${iso}+07:00`);
const NOON = wib("2026-12-05T12:00:00");
const H = 3_600_000;
const w = (n: number, project = 1): WaitingApproval => ({ id: `APR-${n}`, project: `PRJ-${project}`, dibuat: "2026-12-05T04:00:00.000Z" });
const known = (ids: number[]): PushState => reconcile(reconcile(null, [], NOON).state, ids.map((n) => w(n)), NOON).state;

function sent(state: PushState, id: string, at: Date, over: Partial<ApprovalEntry> = {}): PushState {
  return { ...state, approvals: { ...state.approvals, [id]: { ...state.approvals[id], status: "terkirim", terkirim: at.toISOString(), awal: false, ...over } } };
}

// ── payload ─────────────────────────────────────────────────────────────────
describe("payload", () => {
  it("approval baru: judul 'Approval baru · APR-n', isi hanya PRJ-n, klik /ledger, tag per APR", () => {
    expect(newApprovalPayload("APR-12", "PRJ-3")).toEqual({
      title: "Approval baru · APR-12",
      message: "PRJ-3",
      url: "/ledger",
      tag: "apr-APR-12",
      priority: 4,
      tags: ["warning"],
    });
  });

  it("ringkasan: daftar ID terurut, maksimal 5 + sisa", () => {
    expect(summaryPayload(["APR-9", "APR-2", "APR-10"])).toMatchObject({ title: "Approval baru · 3 menunggu", message: "APR-2, APR-9, APR-10", tag: "apr-r-APR-2" });
    expect(summaryPayload(["APR-1", "APR-2", "APR-3", "APR-4", "APR-5", "APR-6", "APR-7"]).message).toBe("APR-1, APR-2, APR-3, APR-4, APR-5 (+2)");
  });

  it("pengingat: umur dibulatkan ke bawah, tag tetap", () => {
    expect(reminderPayload([{ id: "APR-7", umur: "4 jam" }, { id: "APR-3", umur: "2 hr 1 jam" }])).toMatchObject({
      title: "Pengingat · 2 approval menunggu",
      message: "APR-3 (2 hr 1 jam), APR-7 (4 jam)",
      tag: "apr-pengingat",
      tags: ["bell"],
    });
  });

  it("semua pembangun lolos assertSafePayload; tag muat sebagai header Topic (≤ 32)", () => {
    const ids = Array.from({ length: 9 }, (_, i) => `APR-${1_000_000_000 + i}`);
    for (const p of [
      newApprovalPayload("APR-9999999999", "PRJ-9999999999"),
      summaryPayload(ids),
      reminderPayload(ids.map((id) => ({ id, umur: "<1 jam" }))),
      reminderPayload([{ id: "APR-1", umur: "41 hr 23 jam" }]),
    ]) {
      expect(() => assertSafePayload(p)).not.toThrow();
      expect(p.tag.length).toBeLessThanOrEqual(32);
      expect(p.tag).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  const good = newApprovalPayload("APR-1", "PRJ-1");
  it.each([
    ["nama proyek di judul", { ...good, title: "Approval baru · Klien Rahasia" }],
    ["nama proyek di isi", { ...good, message: "Klien Rahasia" }],
    ["isi kartu", { ...good, message: "PRJ-1 Kontrak 2M" }],
    ["field kartu", { ...good, kartu: { keputusan: "x" } }],
    ["field body", { ...good, body: "x" }],
    ["url lain", { ...good, url: "/s/abc" }],
    ["url absolut", { ...good, url: "https://evil.example/ledger" }],
    ["tag bebas", { ...good, tag: "../x" }],
    ["tag terlalu panjang", { ...good, tag: `apr-${"x".repeat(29)}` }],
    ["prioritas lain", { ...good, priority: 5 }],
    ["tags salah", { ...good, tags: ["bell"] }],
    ["newline", { ...good, message: "PRJ-1\nrahasia" }],
    ["ringkasan + teks", { ...summaryPayload(["APR-1", "APR-2"]), message: "APR-1, APR-2 dari Klien" }],
    ["pengingat + teks", { ...reminderPayload([{ id: "APR-1", umur: "4 jam" }]), message: "APR-1 (4 jam) klien" }],
    ["tanpa field", { title: good.title }],
  ])("ditolak: %s", (_label, p) => {
    expect(() => assertSafePayload(p)).toThrow(/payload push ditolak/);
  });
});

// ── waktu ───────────────────────────────────────────────────────────────────
describe("jam senyap WIB (22:00-07:00, melewati tengah malam)", () => {
  it.each([
    ["2026-12-05T21:59:59.999", false],
    ["2026-12-05T22:00:00.000", true],
    ["2026-12-05T23:59:59", true],
    ["2026-12-06T00:00:00", true],
    ["2026-12-06T03:30:00", true],
    ["2026-12-06T06:59:59.999", true],
    ["2026-12-06T07:00:00", false],
    ["2026-12-06T12:00:00", false],
  ])("%s WIB → senyap %s", (at, expected) => {
    expect(inQuietHours(wib(at), QUIET)).toBe(expected);
  });

  it("zona waktu: 15:00Z = 22:00 WIB, 00:00Z = 07:00 WIB; detik dibulatkan ke bawah", () => {
    expect(wibMinuteOfDay(new Date("2026-12-05T15:00:00Z"))).toBe(22 * 60);
    expect(wibMinuteOfDay(new Date("2026-12-05T14:59:59.999Z"))).toBe(21 * 60 + 59);
    expect(wibMinuteOfDay(new Date("2026-12-06T00:00:00Z"))).toBe(7 * 60);
    expect(wibMinuteOfDay(new Date("2026-12-05T16:59:30Z"))).toBe(23 * 60 + 59);
    expect(wibMinuteOfDay(new Date("2026-12-05T17:00:00Z"))).toBe(0);
    expect(wibMinuteOfDay(new Date("1969-12-31T23:30:00Z"))).toBe(6 * 60 + 30); // sebelum epoch: modulo tetap positif
  });

  it("rentang di siang hari dan tanpa jam senyap", () => {
    expect(inQuietHours(wib("2026-12-05T13:30:00"), { startMin: 780, endMin: 840 })).toBe(true);
    expect(inQuietHours(wib("2026-12-05T14:00:00"), { startMin: 780, endMin: 840 })).toBe(false);
    expect(inQuietHours(wib("2026-12-05T23:00:00"), null)).toBe(false);
  });

  it("ageLabel", () => {
    const at = new Date("2026-12-05T10:00:00Z");
    expect(ageLabel("2026-12-05T09:00:00.001Z", at)).toBe("<1 jam");
    expect(ageLabel("2026-12-05T01:00:00Z", at)).toBe("9 jam");
    expect(ageLabel("2026-12-03T09:00:00Z", at)).toBe("2 hr 1 jam");
    expect(ageLabel("2026-12-06T00:00:00Z", at)).toBe("<1 jam");
  });
});

// ── perencanaan ─────────────────────────────────────────────────────────────
describe("planCycle: approval baru", () => {
  it("≤ batchMax → satu push per approval, niat 'mengirim' + tag tercatat", () => {
    const p = planCycle(known([2, 1]), NOON, CFG);
    expect(p.pushes.map((x) => [x.kind, x.payload.title, x.payload.tag])).toEqual([
      ["baru", "Approval baru · APR-1", "apr-APR-1"],
      ["baru", "Approval baru · APR-2", "apr-APR-2"],
    ]);
    expect(p.state.approvals["APR-1"]).toMatchObject({ status: "mengirim", tag: "apr-APR-1" });
  });

  it("> batchMax → satu ringkasan 'N approval baru'", () => {
    const p = planCycle(known([1, 2, 3, 4]), NOON, CFG);
    expect(p.pushes).toHaveLength(1);
    expect(p.pushes[0]).toMatchObject({ kind: "ringkasan", ids: ["APR-1", "APR-2", "APR-3", "APR-4"], payload: { title: "Approval baru · 4 menunggu" } });
    expect(Object.values(p.state.approvals).every((e) => e.tag === "apr-r-APR-1")).toBe(true);
  });

  it("jalan pertama tanpa state → tepat SATU push ringkasan untuk semua yang sudah menunggu", () => {
    const first = reconcile(null, [w(1), w(2)], NOON).state;
    const p = planCycle(first, NOON, CFG);
    expect(p.pushes).toHaveLength(1);
    expect(p.pushes[0].payload.title).toBe("Approval baru · 2 menunggu");
    // Satu approval saat jalan pertama tetap satu push.
    expect(planCycle(reconcile(null, [w(5)], NOON).state, NOON, CFG).pushes.map((x) => x.payload.title)).toEqual(["Approval baru · APR-5"]);
    // Jalan pertama dengan banyak approval: tetap satu push.
    const many = reconcile(null, Array.from({ length: 40 }, (_, i) => w(i + 1)), NOON).state;
    expect(planCycle(many, NOON, CFG).pushes).toHaveLength(1);
  });

  it("jam senyap TIDAK menahan approval baru (23:30 dan 03:00 WIB tetap dikirim)", () => {
    for (const at of [wib("2026-12-05T23:30:00"), wib("2026-12-06T03:00:00")]) {
      const p = planCycle(known([1]), at, CFG);
      expect(p.pushes.map((x) => x.kind)).toEqual(["baru"]);
      expect(p.ditunda).toBe(0);
    }
  });

  it("cobaLagi di masa depan → belum dikirim; lewat → dikirim", () => {
    const s = known([1]);
    s.approvals["APR-1"].cobaLagi = new Date(NOON.getTime() + 60_000).toISOString();
    expect(planCycle(s, NOON, CFG).pushes).toEqual([]);
    expect(planCycle(s, new Date(NOON.getTime() + 60_000), CFG).pushes).toHaveLength(1);
  });
});

describe("planCycle: batas laju (ditunda, tidak dibuang)", () => {
  const full = (s: PushState, n: number, at = NOON): PushState => ({ ...s, kirim: Array.from({ length: n }, (_, i) => new Date(at.getTime() - i * 1000).toISOString()) });

  it("slot habis → tidak ada push, semua tetap 'antre', dihitung ditunda", () => {
    const p = planCycle(full(known([1, 2]), 6), NOON, CFG);
    expect(p.pushes).toEqual([]);
    expect(p.ditunda).toBe(2);
    expect(Object.values(p.state.approvals).map((e) => e.status)).toEqual(["antre", "antre"]);
  });

  it("jendela bergeser → yang ditunda terkirim kemudian (sebagai ringkasan bila > batchMax)", () => {
    let s = full(known([1, 2, 3, 4, 5]), 6);
    expect(planCycle(s, NOON, CFG).pushes).toEqual([]);
    const later = new Date(NOON.getTime() + 15 * 60_000 + 1);
    const p = planCycle(s, later, CFG);
    expect(p.pushes.map((x) => x.payload.title)).toEqual(["Approval baru · 5 menunggu"]);
    expect(p.state.kirim).toEqual([]); // riwayat di luar jendela dibuang
    s = p.state;
    expect(Object.values(s.approvals).every((e) => e.status === "mengirim")).toBe(true);
  });

  it("slot tersisa lebih sedikit dari approval → satu ringkasan (memakai satu slot)", () => {
    const p = planCycle(full(known([1, 2]), 5), NOON, CFG);
    expect(p.pushes.map((x) => x.kind)).toEqual(["ringkasan"]);
  });

  it("approval baru didahulukan; pengingat ditunda bila slot habis", () => {
    let s = sent(known([1, 2]), "APR-1", new Date(NOON.getTime() - 5 * H));
    s = full(s, 5);
    const p = planCycle(s, NOON, CFG);
    expect(p.pushes.map((x) => x.kind)).toEqual(["baru"]);
    expect(p.pengingatDitunda).toBe(1);
  });

  it("banyak siklus tidak pernah melebihi rateMax dalam satu jendela", () => {
    let s = reconcile(reconcile(null, [], NOON).state, [], NOON).state;
    let pushes = 0;
    for (let i = 0; i < 60; i++) {
      const at = new Date(NOON.getTime() + i * 10_000);
      s = reconcile(s, Array.from({ length: i + 1 }, (_, k) => w(k + 1)), at).state;
      const p = planCycle(s, at, CFG);
      s = p.state;
      for (const push of p.pushes) {
        s = applyResult(s, push, { sent: 1, total: 1 }, at);
        pushes += 1;
      }
      expect(s.kirim.filter((t) => Date.parse(t) > at.getTime() - CFG.rateWindowMs).length).toBeLessThanOrEqual(6);
    }
    expect(pushes).toBeLessThanOrEqual(6);
    expect(Object.values(s.approvals).filter((e) => e.status !== "terkirim").length).toBeGreaterThan(0); // sisanya antre, bukan hilang
  });
});

describe("planCycle: pengingat", () => {
  const t0 = wib("2026-12-05T08:00:00");
  const base = () => sent(known([1]), "APR-1", t0);

  it("tiap 4 jam sejak terkirim, maksimal 3, lalu berhenti", () => {
    let s = base();
    expect(planCycle(s, new Date(t0.getTime() + 4 * H - 1), CFG).pushes).toEqual([]);
    const times: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const at = new Date(t0.getTime() + i * 4 * H);
      if (inQuietHours(at, QUIET)) continue;
      const p = planCycle(s, at, CFG);
      for (const push of p.pushes) {
        expect(push.kind).toBe("pengingat");
        s = applyResult(p.state, push, { sent: 1, total: 1 }, at);
        times.push(at.toISOString());
      }
    }
    expect(s.approvals["APR-1"].pengingat).toBe(3);
    expect(times).toHaveLength(3);
    expect(planCycle(s, new Date(t0.getTime() + 40 * H), CFG).pushes).toEqual([]);
  });

  it("pengingat jatuh tempo saat jam senyap ditunda sampai 07:00 WIB", () => {
    const s = sent(known([1]), "APR-1", wib("2026-12-05T19:00:00"));
    const at23 = wib("2026-12-05T23:00:00");
    const p = planCycle(s, at23, CFG);
    expect(p.pushes).toEqual([]);
    expect(p.pengingatDitunda).toBe(1);
    expect(planCycle(s, wib("2026-12-06T06:59:59"), CFG).pushes).toEqual([]);
    const morning = planCycle(s, wib("2026-12-06T07:00:00"), CFG);
    expect(morning.pushes.map((x) => x.payload.message)).toEqual(["APR-1 (20 jam)"]);
  });

  it("beberapa jatuh tempo → satu push gabungan", () => {
    let s = sent(known([1, 2, 3]), "APR-1", t0);
    s = sent(s, "APR-3", t0);
    const p = planCycle(s, new Date(t0.getTime() + 4 * H), CFG);
    expect(p.pushes).toHaveLength(2); // APR-2 baru + satu pengingat gabungan
    expect(p.pushes[1]).toMatchObject({ kind: "pengingat", ids: ["APR-1", "APR-3"], payload: { title: "Pengingat · 2 approval menunggu" } });
  });

  it("REMINDER_HOURS=0 atau MAX=0 → tidak ada pengingat", () => {
    const at = new Date(t0.getTime() + 10 * H);
    expect(planCycle(base(), at, { ...CFG, reminderEveryMs: 0 }).pushes).toEqual([]);
    expect(planCycle(base(), at, { ...CFG, reminderMax: 0 }).pushes).toEqual([]);
  });

  it("approval diputuskan → entri hilang → pengingat berhenti", () => {
    const s = reconcile(base(), [], t0).state;
    expect(planCycle(s, new Date(t0.getTime() + 8 * H), CFG).pushes).toEqual([]);
  });
});

describe("planCycle: kirim ulang setelah crash", () => {
  it("grup 'mengirim' dikirim ulang dengan tag yang SAMA", () => {
    const p1 = planCycle(known([1, 2, 3, 4]), NOON, CFG);
    const tag = p1.pushes[0].payload.tag;
    const p2 = planCycle(p1.state, new Date(NOON.getTime() + 30_000), CFG);
    expect(p2.pushes).toHaveLength(1);
    expect(p2.pushes[0].payload).toEqual(p1.pushes[0].payload);
    expect(p2.pushes[0].payload.tag).toBe(tag);
  });

  it("anggota grup diputuskan sebelum kirim ulang → tag tetap (menimpa notifikasi lama)", () => {
    const p1 = planCycle(known([1, 2, 3, 4]), NOON, CFG);
    const shrunk = reconcile(p1.state, [w(3)], NOON).state;
    const p2 = planCycle(shrunk, NOON, CFG);
    expect(p2.pushes[0].payload).toMatchObject({ tag: "apr-r-APR-1", title: "Approval baru · 1 menunggu", message: "APR-3" });
    expect(() => assertSafePayload(p2.pushes[0].payload)).not.toThrow();
  });

  it("approval baru yang datang bersama kirim ulang tidak digabung ke grup lama", () => {
    const p1 = planCycle(known([1]), NOON, CFG);
    const s = reconcile(p1.state, [w(1), w(2)], NOON).state;
    const p2 = planCycle(s, NOON, CFG);
    expect(p2.pushes.map((x) => x.payload.tag)).toEqual(["apr-APR-1", "apr-APR-2"]);
  });

  it("groupTag", () => {
    expect(groupTag(["APR-3"])).toBe("apr-APR-3");
    expect(groupTag(["APR-10", "APR-9"])).toBe("apr-r-APR-9");
  });
});

describe("applyResult", () => {
  const plan = () => planCycle(known([1]), NOON, CFG);

  it("≥1 perangkat menerima → terkirim, slot laju tercatat", () => {
    const p = plan();
    const s = applyResult(p.state, p.pushes[0], { sent: 1, total: 2 }, NOON);
    expect(s.approvals["APR-1"]).toMatchObject({ status: "terkirim", terkirim: NOON.toISOString(), percobaan: 0, cobaLagi: null, awal: false });
    expect(s.kirim).toEqual([NOON.toISOString()]);
  });

  it("belum ada perangkat → tetap antre tanpa menambah percobaan (tidak hilang)", () => {
    const p = plan();
    const s = applyResult(p.state, p.pushes[0], { sent: 0, total: 0 }, NOON);
    expect(s.approvals["APR-1"]).toMatchObject({ status: "antre", tag: null, percobaan: 0, cobaLagi: null });
    expect(s.kirim).toEqual([]);
  });

  it("semua perangkat gagal → antre dengan backoff 1, 5, 15, 30, 60, 60 menit", () => {
    let s = known([1]);
    let at = NOON;
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const p = planCycle(s, at, CFG);
      expect(p.pushes).toHaveLength(1);
      s = applyResult(p.state, p.pushes[0], { sent: 0, total: 1 }, at);
      const next = Date.parse(s.approvals["APR-1"].cobaLagi!);
      waits.push(next - at.getTime());
      at = new Date(next);
    }
    expect(waits).toEqual([...RETRY_BACKOFF_MS, RETRY_BACKOFF_MS[4]]);
  });

  it("pengingat hanya dihitung bila diterima", () => {
    const s0 = sent(known([1]), "APR-1", NOON);
    const at = new Date(NOON.getTime() + 4 * H);
    const p = planCycle(s0, at, CFG);
    expect(applyResult(p.state, p.pushes[0], { sent: 0, total: 1 }, at).approvals["APR-1"].pengingat).toBe(0);
    expect(applyResult(p.state, p.pushes[0], { sent: 1, total: 1 }, at).approvals["APR-1"]).toMatchObject({ pengingat: 1, pengingatTerakhir: at.toISOString() });
  });

  it("entri yang sudah hilang diabaikan", () => {
    const p = plan();
    const gone = reconcile(p.state, [], NOON).state;
    expect(applyResult(gone, p.pushes[0], { sent: 1, total: 1 }, NOON).approvals).toEqual({});
  });
});
