"use client";

import { useEffect, useSyncExternalStore } from "react";

import {
  COLOR_MODE_ATTR,
  COLOR_MODE_DEFAULT,
  COLOR_MODE_EVENT,
  COLOR_MODE_KEY,
  DARK_QUERY,
  THEME_COLOR,
  parseColorMode,
  resolveColorMode,
  type ColorModePref,
} from "@/lib/theme/color-mode";

function readStored(): ColorModePref {
  try {
    return parseColorMode(window.localStorage.getItem(COLOR_MODE_KEY));
  } catch {
    return COLOR_MODE_DEFAULT;
  }
}

/** Last pref applied in THIS document (storage may be blocked). */
let current: ColorModePref | null = null;

function systemDark(): boolean {
  return window.matchMedia?.(DARK_QUERY).matches ?? true;
}

/** Same mechanics as COLOR_MODE_SCRIPT: attribute + `.dark` class + theme-color. */
function apply(pref: ColorModePref) {
  current = pref;
  const mode = resolveColorMode(pref, systemDark());
  const root = document.documentElement;
  if (mode === "light") {
    root.setAttribute(COLOR_MODE_ATTR, "light");
    root.classList.remove("dark");
  } else {
    root.removeAttribute(COLOR_MODE_ATTR);
    root.classList.add("dark");
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[mode]);
  window.dispatchEvent(new Event(COLOR_MODE_EVENT));
}

/** Persist + apply instantly (no reload). Storage blocked → this session only. */
export function setColorMode(pref: ColorModePref): void {
  try {
    window.localStorage.setItem(COLOR_MODE_KEY, pref);
  } catch {
    // ignore: the mode still applies for this page
  }
  apply(pref);
}

function subscribe(onChange: () => void) {
  window.addEventListener(COLOR_MODE_EVENT, onChange);
  return () => window.removeEventListener(COLOR_MODE_EVENT, onChange);
}

/** The chosen pref (Terang/Gelap/Sistem) — "dark" on the server. */
export function useColorMode(): ColorModePref {
  return useSyncExternalStore(subscribe, () => current ?? readStored(), () => COLOR_MODE_DEFAULT);
}

/**
 * Mounted once in the root layout: re-applies the stored pref after
 * hydration (belt-and-braces with the head script), follows changes made in
 * OTHER tabs via `storage`, and — for "Sistem" — follows the OS live.
 */
export function ColorModeSync() {
  useEffect(() => {
    apply(readStored());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === COLOR_MODE_KEY) apply(readStored());
    };
    const media = window.matchMedia?.(DARK_QUERY);
    const onSystem = () => {
      if ((current ?? readStored()) === "system") apply("system");
    };
    window.addEventListener("storage", onStorage);
    media?.addEventListener("change", onSystem);
    return () => {
      window.removeEventListener("storage", onStorage);
      media?.removeEventListener("change", onSystem);
    };
  }, []);
  return null;
}
