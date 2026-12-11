/**
 * Homescreen (root `/`) logic — pure and time-injected, so greetings, day
 * groups, stats and the hero mascot state are all testable. All copy is
 * Bahasa Indonesia. Times are epoch MILLISECONDS in the viewer's local zone
 * (callers compute `now` after mount — never during SSR).
 */
import { NO_MESSAGES_PREVIEW, UNTITLED_TITLE } from "@/lib/gateway/shared";
import type { MascotState } from "@/lib/mascot/engine";
import type { DayPeriod } from "@/lib/home/sky";

export interface HomeSession {
  id: string;
  title: string;
  status: "working" | "approval" | "error" | "idle";
  time: string;
  preview: string;
  /** Epoch ms of last activity (live gateway rows only). */
  lastActiveAt?: number;
}

export type HomeSource = "loading" | "live" | "mock";

/* ---------------- Greeting ---------------- */

/** pagi 04–10, siang 10–15, sore 15–18, malam 18–04 (local hour). */
export function dayPeriod(hour: number): DayPeriod {
  if (hour >= 4 && hour < 10) return "pagi";
  if (hour >= 10 && hour < 15) return "siang";
  if (hour >= 15 && hour < 18) return "sore";
  return "malam";
}

export function greetingFor(period: DayPeriod): string {
  return `Selamat ${period}`;
}

const DATE_FMT = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long" });
/** "Minggu, 29 November". */
export function formatTanggal(now: number): string {
  return DATE_FMT.format(new Date(now));
}

/* ---------------- Time ---------------- */

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole local calendar days between `ts` and `now` (DST-safe via rounding). */
export function calendarDaysAgo(ts: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000);
}

export type DayGroup = "today" | "yesterday" | "week" | "older";
export const DAY_GROUP_LABEL: Record<DayGroup, string> = {
  today: "Hari ini",
  yesterday: "Kemarin",
  week: "7 hari terakhir",
  older: "Lebih lama",
};

export function dayGroup(ts: number, now: number): DayGroup {
  const days = calendarDaysAgo(ts, now);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return "week";
  return "older";
}

/**
 * Indonesian relative time. `compact` for the narrow row column
 * ("12 mnt", "3 jam"), otherwise with "lalu" ("12 mnt lalu").
 */
export function relativeId(ts: number, now: number, compact = false): string {
  const sec = Math.max(0, (now - ts) / 1000);
  if (sec < 90) return compact ? "baru" : "baru saja";
  const lalu = compact ? "" : " lalu";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} mnt${lalu}`;
  const hours = Math.round(min / 60);
  if (hours < 24 && calendarDaysAgo(ts, now) === 0) return `${hours} jam${lalu}`;
  const days = Math.max(1, calendarDaysAgo(ts, now));
  if (days === 1) return "kemarin";
  if (days < 30) return `${days} hr${lalu}`;
  return `${Math.round(days / 30)} bln${lalu}`;
}

/* ---------------- Sessions ---------------- */

const MESSAGES_RE = /^(\d+) messages$/;

/** Row copy in Indonesian for the homescreen (rail keeps the shared mapping). */
export function localizeSession<T extends HomeSession>(s: T, now: number | null): T {
  const preview =
    s.preview === NO_MESSAGES_PREVIEW
      ? "Belum ada pesan"
      : s.preview.replace(MESSAGES_RE, (_, n: string) => `${n} pesan`);
  return {
    ...s,
    title: s.title === UNTITLED_TITLE ? "Sesi tanpa judul" : s.title,
    preview,
    time: s.lastActiveAt !== undefined && now !== null ? relativeId(s.lastActiveAt, now, true) : s.time,
  };
}

/**
 * Sessions that are blocked on the user — approval or clarify pending (both
 * map to status "approval" via deriveStatus). Plain "working" is NOT here:
 * it needs nothing from the user.
 */
export function attentionSessions<T extends HomeSession>(sessions: readonly T[], max = 3): T[] {
  return sessions.filter((s) => s.status === "approval").slice(0, max);
}

/**
 * Day groups in display order, empty groups dropped, list order kept inside
 * each group. Returns null when grouping is meaningless (no timestamps —
 * e.g. mock data) so the caller renders a flat list.
 */
export function groupSessions<T extends HomeSession>(
  sessions: readonly T[],
  now: number
): { group: DayGroup; label: string; sessions: T[] }[] | null {
  if (!sessions.some((s) => s.lastActiveAt !== undefined)) return null;
  const order: DayGroup[] = ["today", "yesterday", "week", "older"];
  const buckets = new Map<DayGroup, T[]>(order.map((g) => [g, []]));
  for (const s of sessions) {
    const g = s.lastActiveAt === undefined ? "older" : dayGroup(s.lastActiveAt, now);
    buckets.get(g)!.push(s);
  }
  return order
    .filter((g) => buckets.get(g)!.length > 0)
    .map((g) => ({ group: g, label: DAY_GROUP_LABEL[g], sessions: buckets.get(g)! }));
}

/* ---------------- Hero ---------------- */

export interface HomeStat {
  label: string;
  value: string;
  /** Small second line; `tone` colours it. */
  note?: string;
  tone?: "neutral" | "approval" | "working";
}

/** The three hero cards: Hari ini · Berjalan · Terakhir aktif. */
export function homeStats(sessions: readonly HomeSession[], source: HomeSource, now: number): HomeStat[] {
  if (source !== "live") {
    const note = source === "mock" ? "Gateway offline" : undefined;
    return [
      { label: "Hari ini", value: "—", note },
      { label: "Berjalan", value: "—", note },
      { label: "Terakhir aktif", value: "—", note },
    ];
  }
  const today = sessions.filter((s) => s.lastActiveAt !== undefined && dayGroup(s.lastActiveAt, now) === "today").length;
  const approval = sessions.filter((s) => s.status === "approval").length;
  const working = sessions.filter((s) => s.status === "working").length;
  const latest = sessions.reduce<number | undefined>(
    (max, s) => (s.lastActiveAt !== undefined && (max === undefined || s.lastActiveAt > max) ? s.lastActiveAt : max),
    undefined
  );
  return [
    { label: "Hari ini", value: `${today} sesi` },
    approval > 0
      ? { label: "Berjalan", value: String(approval + working), note: `${approval} menunggu kamu`, tone: "approval" }
      : working > 0
        ? { label: "Berjalan", value: String(working), note: "Sedang bekerja", tone: "working" }
        : { label: "Berjalan", value: "0", note: "Semua tenang" },
    { label: "Terakhir aktif", value: latest === undefined ? "—" : relativeId(latest, now) },
  ];
}

/**
 * Hero cat. Gateway down beats everything (mock rows carry fake statuses);
 * then approval → tanya, working → kerja, freshly opened → sapa (one loop),
 * else duduk. Loading counts as fresh/duduk, never tidur.
 */
export function heroMascotState(input: {
  source: HomeSource;
  approval: number;
  working: number;
  fresh: boolean;
}): MascotState {
  if (input.source === "mock") return "tidur";
  if (input.source === "live" && input.approval > 0) return "tanya";
  if (input.source === "live" && input.working > 0) return "kerja";
  return input.fresh ? "sapa" : "duduk";
}

/** One full sapa loop (16 frames @ 6 fps ≈ 2.67 s) before settling. */
export const HERO_SAPA_MS = 2700;
/** A resume after this long hidden greets again. */
export const HERO_REGREET_HIDDEN_MS = 10 * 60_000;
