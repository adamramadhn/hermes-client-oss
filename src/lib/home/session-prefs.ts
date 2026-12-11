/**
 * Pin ("Disematkan") & Favorit — per-device session marks, pure logic only
 * (no window access here; the hook in src/hooks/use-session-prefs.ts owns
 * localStorage). Two INDEPENDENT lists of session ids:
 *   - pinned: always shown on the beranda in its own section, in PIN order
 *     (array order = order pinned; a new pin goes to the end).
 *   - favorite: a star mark; drives the "Favorit" quick filter.
 *
 * Ids of sessions missing from the live list are dropped at DERIVE time
 * only — never written back: the gateway list is a recent window (limit), so
 * "absent" may mean "old", not "deleted". A phantom row is never rendered.
 */
import { attentionSessions, type HomeSession } from "@/lib/home/summary";

export const PINNED_SESSIONS_KEY = "hermes:pinned-sessions";
export const FAVORITE_SESSIONS_KEY = "hermes:favorite-sessions";
/** Same-tab change signal (`storage` only fires in OTHER tabs). */
export const SESSION_PREFS_EVENT = "hermes:session-prefs-changed";
/** Hard cap per list so stale ids can't grow storage forever (oldest drop). */
export const MAX_MARKED_SESSIONS = 100;

export type SessionMark = "pinned" | "favorite";
export const SESSION_MARK_KEY: Record<SessionMark, string> = {
  pinned: PINNED_SESSIONS_KEY,
  favorite: FAVORITE_SESSIONS_KEY,
};

/** Stored JSON → clean id list. Garbage / wrong shape → []; dupes and non-strings dropped (first wins). */
export function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item === "" || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.slice(-MAX_MARKED_SESSIONS);
}

export function serializeIdList(ids: readonly string[]): string {
  return JSON.stringify(ids);
}

/** Add at the END (newest pin last) or remove; returns a new array. */
export function toggleId(ids: readonly string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return [...ids, id].slice(-MAX_MARKED_SESSIONS);
}

/** Set membership explicitly (idempotent). */
export function setIdMarked(ids: readonly string[], id: string, marked: boolean): string[] {
  return ids.includes(id) === marked ? [...ids] : toggleId(ids, id);
}

/** Keep only ids present in the live list, order preserved. */
export function pruneIds(ids: readonly string[], liveIds: Iterable<string>): string[] {
  const live = new Set(liveIds);
  return ids.filter((id) => live.has(id));
}

/** Pinned sessions in PIN order; ids without a live session are skipped (no phantom rows). */
export function pinnedSessions<T extends { id: string }>(sessions: readonly T[], pinned: readonly string[]): T[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const out: T[] = [];
  for (const id of pinned) {
    const s = byId.get(id);
    if (s) out.push(s);
  }
  return out;
}

/** Favorite filter: list order kept (it is a filter, not a section). */
export function favoriteSessions<T extends { id: string }>(sessions: readonly T[], favorites: readonly string[]): T[] {
  if (favorites.length === 0) return [];
  const fav = new Set(favorites);
  return sessions.filter((s) => fav.has(s.id));
}

/** Drop sessions whose id is in `exclude` (dedupe between beranda sections). */
export function withoutIds<T extends { id: string }>(sessions: readonly T[], exclude: Iterable<string>): T[] {
  const ex = new Set(exclude);
  if (ex.size === 0) return [...sessions];
  return sessions.filter((s) => !ex.has(s.id));
}

/* ---------------- Beranda derive ---------------- */


/**
 * One pass for the beranda lists, so every section is deduped the same way
 * on mobile and desktop. Priority: Disematkan > Perlu perhatian > list.
 *   - `browsing` = no search and no Favorit filter: only then do the
 *     Disematkan + Perlu perhatian sections exist (filters show a flat list).
 *   - `live` false (loading / mock): no sections (mock ids are not real).
 *   - `favoriteOnly`: the list is narrowed to favorites (search still applies).
 * Ids without a live session are skipped silently (pinnedSessions / filters).
 */
export function deriveHomeLists<T extends HomeSession>(input: {
  /** Every live session, list order. */
  sessions: readonly T[];
  /** After the text search (equal to `sessions` when no query). */
  filtered: readonly T[];
  pinned: readonly string[];
  favorites: readonly string[];
  browsing: boolean;
  live: boolean;
  favoriteOnly: boolean;
  attentionMax?: number;
}): { pinned: T[]; attention: T[]; listed: T[]; favoriteCount: number } {
  const { sessions, filtered, browsing, live } = input;
  const favoriteCount = live ? favoriteSessions(sessions, input.favorites).length : 0;
  const base = input.favoriteOnly ? favoriteSessions(filtered, input.favorites) : [...filtered];
  if (!browsing || !live) return { pinned: [], attention: [], listed: base, favoriteCount };
  const pinned = pinnedSessions(sessions, input.pinned);
  const pinnedIds = pinned.map((s) => s.id);
  const attention = attentionSessions(withoutIds(sessions, pinnedIds), input.attentionMax);
  const listed = withoutIds(base, [...pinnedIds, ...attention.map((s) => s.id)]);
  return { pinned, attention, listed, favoriteCount };
}
