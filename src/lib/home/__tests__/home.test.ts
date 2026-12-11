import { describe, expect, it } from "vitest";

import { mapSessionRow } from "@/lib/gateway/shared";
import { CLOUD, MOON, STARS, SUN, gridRuns, skyColors, skyScene } from "@/lib/home/sky";
import {
  attentionSessions,
  dayGroup,
  dayPeriod,
  formatTanggal,
  greetingFor,
  groupSessions,
  heroMascotState,
  homeStats,
  localizeSession,
  relativeId,
  type HomeSession,
} from "@/lib/home/summary";

/** Local-time constructor: tests stay correct in any TZ. */
const at = (d: number, h = 12, m = 0) => new Date(2026, 10, d, h, m).getTime();
const NOW = at(29, 15, 30); // Minggu 29 Nov 2026, 15:30
const s = (id: string, extra: Partial<HomeSession> = {}): HomeSession => ({
  id,
  title: id,
  status: "idle",
  time: "",
  preview: "",
  ...extra,
});

describe("greeting per jam", () => {
  it("maps the four periods with exact boundaries", () => {
    expect([3, 4, 9, 10, 14, 15, 17, 18, 23, 0].map(dayPeriod)).toEqual([
      "malam", "pagi", "pagi", "siang", "siang", "sore", "sore", "malam", "malam", "malam",
    ]);
    expect(greetingFor("pagi")).toBe("Selamat pagi");
  });
  it("formats an Indonesian date", () => {
    expect(formatTanggal(NOW)).toBe("Minggu, 29 November");
  });
});

describe("kelompok hari + waktu relatif", () => {
  it("groups by local calendar day, not 24h windows", () => {
    expect(dayGroup(at(29, 0, 5), NOW)).toBe("today");
    expect(dayGroup(at(28, 23, 59), at(29, 0, 1))).toBe("yesterday");
    expect(dayGroup(at(23), NOW)).toBe("week");
    expect(dayGroup(at(22), NOW)).toBe("older");
  });
  it("relativeId: long and compact forms", () => {
    expect(relativeId(NOW - 30_000, NOW)).toBe("baru saja");
    expect(relativeId(NOW - 12 * 60_000, NOW)).toBe("12 mnt lalu");
    expect(relativeId(NOW - 3 * 3_600_000, NOW, true)).toBe("3 jam");
    expect(relativeId(at(28, 20), NOW)).toBe("kemarin");
    expect(relativeId(at(24), NOW, true)).toBe("5 hr");
  });
  it("groupSessions keeps order, drops empty groups, null without timestamps", () => {
    const list = [s("a", { lastActiveAt: at(29, 9) }), s("b", { lastActiveAt: at(20) }), s("c", { lastActiveAt: at(29, 8) })];
    const groups = groupSessions(list, NOW)!;
    expect(groups.map((g) => g.label)).toEqual(["Hari ini", "Lebih lama"]);
    expect(groups[0].sessions.map((x) => x.id)).toEqual(["a", "c"]);
    expect(groupSessions([s("m")], NOW)).toBeNull();
  });
});

describe("baris sesi + perhatian", () => {
  it("localizes the shared English fallbacks only", () => {
    const row = mapSessionRow({ id: "x", message_count: 4, last_active: NOW / 1000 - 600 });
    const loc = localizeSession(row, NOW);
    expect(row.lastActiveAt).toBe(NOW - 600_000);
    expect(loc.title).toBe("Sesi tanpa judul");
    expect(loc.preview).toBe("4 pesan");
    expect(loc.time).toBe("10 mnt");
    expect(localizeSession(mapSessionRow({ id: "y" }), NOW).preview).toBe("Belum ada pesan");
    expect(localizeSession(s("z", { preview: "halo", time: "4m" }), null).time).toBe("4m");
  });
  it("attention: only sessions waiting on the user (approval/clarify), capped", () => {
    const list = [
      s("w1", { status: "working" }),
      s("a1", { status: "approval" }),
      s("i"),
      s("a2", { status: "approval" }),
      s("e", { status: "error" }),
      s("a3", { status: "approval" }),
    ];
    expect(attentionSessions(list).map((x) => x.id)).toEqual(["a1", "a2", "a3"]);
    expect(attentionSessions(list, 2).map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(attentionSessions([s("w", { status: "working" })])).toEqual([]);
  });
});

describe("hero", () => {
  it("stats: hari ini / berjalan / terakhir aktif", () => {
    const list = [
      s("a", { lastActiveAt: NOW - 12 * 60_000, status: "approval" }),
      s("b", { lastActiveAt: at(29, 8), status: "working" }),
      s("c", { lastActiveAt: at(20) }),
    ];
    expect(homeStats(list, "live", NOW)).toEqual([
      { label: "Hari ini", value: "2 sesi" },
      { label: "Berjalan", value: "2", note: "1 menunggu kamu", tone: "approval" },
      { label: "Terakhir aktif", value: "12 mnt lalu" },
    ]);
    expect(homeStats([s("c", { lastActiveAt: at(20) })], "live", NOW)[1]).toEqual({ label: "Berjalan", value: "0", note: "Semua tenang" });
    expect(homeStats(list, "mock", NOW).every((x) => x.value === "—" && x.note === "Gateway offline")).toBe(true);
  });
  it("mascot priority: down > approval > working > fresh > duduk", () => {
    const base = { source: "live" as const, approval: 0, working: 0, fresh: false };
    expect(heroMascotState({ ...base, source: "mock", approval: 2, fresh: true })).toBe("tidur");
    expect(heroMascotState({ ...base, approval: 1, working: 1 })).toBe("tanya");
    expect(heroMascotState({ ...base, working: 1, fresh: true })).toBe("kerja");
    expect(heroMascotState({ ...base, fresh: true })).toBe("sapa");
    expect(heroMascotState(base)).toBe("duduk");
    expect(heroMascotState({ ...base, source: "loading", fresh: true })).toBe("sapa");
  });
});

describe("langit piksel", () => {
  it("every sky grid is 20×20 and only uses palette letters", () => {
    for (const g of [SUN, MOON, STARS, CLOUD]) {
      expect(g).toHaveLength(20);
      for (const row of g) expect(row).toHaveLength(20);
      for (const period of ["pagi", "siang", "sore", "malam"] as const) {
        const colors = skyColors(period);
        for (const run of gridRuns(g)) expect(colors[run.c]).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });
  it("gridRuns merges horizontal runs and skips '.'", () => {
    expect(gridRuns(["YYW.", "..L."])).toEqual([
      { x: 0, y: 0, w: 2, c: "Y" },
      { x: 2, y: 0, w: 1, c: "W" },
      { x: 2, y: 1, w: 1, c: "L" },
    ]);
  });
  it("scene: moon + stars at night, sun otherwise; sore sun recoloured", () => {
    expect(skyScene("malam")).toEqual({ body: "moon", stars: true, cloud: false });
    expect(skyScene("siang").body).toBe("sun");
    expect(skyColors("sore").Y).not.toBe(skyColors("siang").Y);
  });
});
