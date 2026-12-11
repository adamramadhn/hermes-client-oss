import { describe, expect, it } from "vitest";

import {
  FAVORITE_SESSIONS_KEY,
  MAX_MARKED_SESSIONS,
  PINNED_SESSIONS_KEY,
  deriveHomeLists,
  favoriteSessions,
  parseIdList,
  pinnedSessions,
  pruneIds,
  serializeIdList,
  setIdMarked,
  toggleId,
  withoutIds,
} from "@/lib/home/session-prefs";
import type { HomeSession } from "@/lib/home/summary";

const s = (id: string, status: HomeSession["status"] = "idle"): HomeSession => ({
  id,
  title: `Sesi ${id}`,
  status,
  time: "",
  preview: "",
  lastActiveAt: 0,
});
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe("session prefs — storage format", () => {
  it("uses hermes: keys", () => {
    expect(PINNED_SESSIONS_KEY).toBe("hermes:pinned-sessions");
    expect(FAVORITE_SESSIONS_KEY).toBe("hermes:favorite-sessions");
  });
  it("parses a JSON array of ids, keeps order", () => {
    expect(parseIdList('["b","a","c"]')).toEqual(["b", "a", "c"]);
    expect(parseIdList(serializeIdList(["x", "y"]))).toEqual(["x", "y"]);
  });
  it("garbage / wrong shape → []", () => {
    expect(parseIdList(null)).toEqual([]);
    expect(parseIdList(undefined)).toEqual([]);
    expect(parseIdList("")).toEqual([]);
    expect(parseIdList("{oops")).toEqual([]);
    expect(parseIdList('{"a":1}')).toEqual([]);
    expect(parseIdList('"a"')).toEqual([]);
  });
  it("drops non-strings, empty strings and duplicates (first wins)", () => {
    expect(parseIdList('["a",1,null,"","b","a"]')).toEqual(["a", "b"]);
  });
  it("caps to the newest MAX ids", () => {
    const many = Array.from({ length: MAX_MARKED_SESSIONS + 5 }, (_, i) => `s${i}`);
    const parsed = parseIdList(JSON.stringify(many));
    expect(parsed).toHaveLength(MAX_MARKED_SESSIONS);
    expect(parsed[0]).toBe("s5");
  });
});

describe("session prefs — toggle & order", () => {
  it("toggle appends a new id at the end (pin order)", () => {
    expect(toggleId(["a", "b"], "c")).toEqual(["a", "b", "c"]);
  });
  it("toggle removes an existing id, order of the rest kept", () => {
    expect(toggleId(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });
  it("re-pinning moves the id to the end", () => {
    expect(toggleId(toggleId(["a", "b", "c"], "a"), "a")).toEqual(["b", "c", "a"]);
  });
  it("does not mutate its input", () => {
    const list = ["a"];
    toggleId(list, "b");
    expect(list).toEqual(["a"]);
  });
  it("setIdMarked is idempotent", () => {
    expect(setIdMarked(["a"], "a", true)).toEqual(["a"]);
    expect(setIdMarked(["a"], "b", false)).toEqual(["a"]);
    expect(setIdMarked(["a"], "b", true)).toEqual(["a", "b"]);
    expect(setIdMarked(["a", "b"], "a", false)).toEqual(["b"]);
  });
  it("adding beyond the cap drops the oldest", () => {
    const full = Array.from({ length: MAX_MARKED_SESSIONS }, (_, i) => `s${i}`);
    const next = toggleId(full, "new");
    expect(next).toHaveLength(MAX_MARKED_SESSIONS);
    expect(next[0]).toBe("s1");
    expect(next.at(-1)).toBe("new");
  });
});

describe("session prefs — prune & derive", () => {
  it("prune keeps only live ids, in stored order", () => {
    expect(pruneIds(["gone", "b", "a"], ["a", "b", "c"])).toEqual(["b", "a"]);
  });
  it("pinnedSessions follows PIN order, skips deleted sessions (no phantom)", () => {
    const sessions = [s("a"), s("b"), s("c")];
    expect(ids(pinnedSessions(sessions, ["c", "deleted", "a"]))).toEqual(["c", "a"]);
    expect(pinnedSessions(sessions, [])).toEqual([]);
  });
  it("favoriteSessions keeps list order and skips deleted ids", () => {
    const sessions = [s("a"), s("b"), s("c")];
    expect(ids(favoriteSessions(sessions, ["c", "gone", "a"]))).toEqual(["a", "c"]);
  });
  it("withoutIds removes the given ids", () => {
    expect(ids(withoutIds([s("a"), s("b")], ["a"]))).toEqual(["b"]);
  });
});

describe("deriveHomeLists — state matrix", () => {
  const sessions = [s("p1"), s("pf"), s("f1"), s("ap", "approval"), s("x"), s("pa", "approval")];
  const pinned = ["pa", "pf", "p1", "deleted"];
  const favorites = ["pf", "f1", "gone"];
  const base = { sessions, filtered: sessions, pinned, favorites, live: true };

  it("browsing: pinned in pin order, deleted pin dropped, no session twice", () => {
    const out = deriveHomeLists({ ...base, browsing: true, favoriteOnly: false });
    expect(ids(out.pinned)).toEqual(["pa", "pf", "p1"]);
    // pinned wins over Perlu perhatian: "pa" (approval) stays in Disematkan.
    expect(ids(out.attention)).toEqual(["ap"]);
    expect(ids(out.listed)).toEqual(["f1", "x"]);
    const all = [...out.pinned, ...out.attention, ...out.listed].map((x) => x.id);
    expect(new Set(all).size).toBe(all.length);
    expect(out.favoriteCount).toBe(2);
  });
  it("no pins at all → empty pinned section", () => {
    const out = deriveHomeLists({ ...base, pinned: [], browsing: true, favoriteOnly: false });
    expect(out.pinned).toEqual([]);
    expect(ids(out.attention)).toEqual(["ap", "pa"]);
  });
  it("only deleted pins → empty pinned section (not a phantom row)", () => {
    const out = deriveHomeLists({ ...base, pinned: ["deleted"], browsing: true, favoriteOnly: false });
    expect(out.pinned).toEqual([]);
  });
  it("search active → no sections, flat filtered list (pinned included)", () => {
    const filtered = [s("p1"), s("x")];
    const out = deriveHomeLists({ ...base, filtered, browsing: false, favoriteOnly: false });
    expect(out.pinned).toEqual([]);
    expect(out.attention).toEqual([]);
    expect(ids(out.listed)).toEqual(["p1", "x"]);
  });
  it("Favorit filter → only favorites (pinned+favorit too), no sections", () => {
    const out = deriveHomeLists({ ...base, browsing: false, favoriteOnly: true });
    expect(out.pinned).toEqual([]);
    expect(ids(out.listed)).toEqual(["pf", "f1"]);
  });
  it("Favorit filter + search combine", () => {
    const out = deriveHomeLists({ ...base, filtered: [s("f1"), s("x")], browsing: false, favoriteOnly: true });
    expect(ids(out.listed)).toEqual(["f1"]);
  });
  it("not live (loading / mock) → no sections, no favorite count", () => {
    const out = deriveHomeLists({ ...base, live: false, browsing: true, favoriteOnly: false });
    expect(out.pinned).toEqual([]);
    expect(out.attention).toEqual([]);
    expect(out.favoriteCount).toBe(0);
    expect(out.listed).toHaveLength(sessions.length);
  });
});
