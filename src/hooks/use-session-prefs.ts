"use client";

import { useCallback, useSyncExternalStore } from "react";

import {
  FAVORITE_SESSIONS_KEY,
  PINNED_SESSIONS_KEY,
  SESSION_MARK_KEY,
  SESSION_PREFS_EVENT,
  parseIdList,
  serializeIdList,
  setIdMarked,
  type SessionMark,
} from "@/lib/home/session-prefs";

export interface SessionPrefs {
  pinned: readonly string[];
  favorites: readonly string[];
}

const EMPTY: SessionPrefs = { pinned: [], favorites: [] };

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

// Storage blocked → marks live for this page only (same as other prefs).
const memory: Partial<Record<SessionMark, string>> = {};

let cache: { pinRaw: string | null; favRaw: string | null; value: SessionPrefs } | null = null;

/** Stable snapshot: re-parsed only when the stored strings change. */
function getSnapshot(): SessionPrefs {
  const pinRaw = readRaw(PINNED_SESSIONS_KEY) ?? memory.pinned ?? null;
  const favRaw = readRaw(FAVORITE_SESSIONS_KEY) ?? memory.favorite ?? null;
  if (cache && cache.pinRaw === pinRaw && cache.favRaw === favRaw) return cache.value;
  cache = { pinRaw, favRaw, value: { pinned: parseIdList(pinRaw), favorites: parseIdList(favRaw) } };
  return cache.value;
}

/** Server + hydration pass: nothing marked; real marks arrive right after mount. */
function getServerSnapshot(): SessionPrefs {
  return EMPTY;
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PINNED_SESSIONS_KEY || event.key === FAVORITE_SESSIONS_KEY) onChange();
  };
  window.addEventListener(SESSION_PREFS_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SESSION_PREFS_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Mark/unmark one session; every mounted list (rail, beranda) follows. */
export function setSessionMark(mark: SessionMark, id: string, marked: boolean): void {
  const current = mark === "pinned" ? getSnapshot().pinned : getSnapshot().favorites;
  const next = serializeIdList(setIdMarked(current, id, marked));
  try {
    window.localStorage.setItem(SESSION_MARK_KEY[mark], next);
    delete memory[mark];
  } catch {
    memory[mark] = next;
  }
  window.dispatchEvent(new Event(SESSION_PREFS_EVENT));
}

/**
 * Pinned + favorite session ids (raw, unpruned — prune against the live list
 * at derive time). Empty on the server and during hydration (no mismatch).
 */
export function useSessionPrefs(): SessionPrefs & {
  isPinned: (id: string) => boolean;
  isFavorite: (id: string) => boolean;
} {
  const prefs = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const isPinned = useCallback((id: string) => prefs.pinned.includes(id), [prefs]);
  const isFavorite = useCallback((id: string) => prefs.favorites.includes(id), [prefs]);
  return { ...prefs, isPinned, isFavorite };
}
