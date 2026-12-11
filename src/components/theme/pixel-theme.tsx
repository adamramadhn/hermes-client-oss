"use client";

import { useEffect, useSyncExternalStore } from "react";

import {
  PIXEL_THEME_ATTR,
  PIXEL_THEME_EVENT,
  PIXEL_THEME_KEY,
  PIXEL_THEME_VALUE,
  parsePixelTheme,
  serializePixelTheme,
} from "@/lib/theme/pixel-theme";

function apply(on: boolean) {
  const root = document.documentElement;
  if (on) root.setAttribute(PIXEL_THEME_ATTR, PIXEL_THEME_VALUE);
  else if (root.getAttribute(PIXEL_THEME_ATTR) === PIXEL_THEME_VALUE) root.removeAttribute(PIXEL_THEME_ATTR);
  window.dispatchEvent(new Event(PIXEL_THEME_EVENT));
}

function readStored(): boolean {
  try {
    return parsePixelTheme(window.localStorage.getItem(PIXEL_THEME_KEY));
  } catch {
    return false;
  }
}

/** Persist + apply instantly (no reload). Storage blocked → this session only. */
export function setPixelTheme(on: boolean): void {
  try {
    window.localStorage.setItem(PIXEL_THEME_KEY, serializePixelTheme(on));
  } catch {
    // ignore: the attribute still applies for this page
  }
  apply(on);
}

function subscribe(onChange: () => void) {
  window.addEventListener(PIXEL_THEME_EVENT, onChange);
  return () => window.removeEventListener(PIXEL_THEME_EVENT, onChange);
}

/** Current theme from the <html> attribute (false on the server). */
export function usePixelTheme(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.getAttribute(PIXEL_THEME_ATTR) === PIXEL_THEME_VALUE,
    () => false
  );
}

/**
 * Mounted once in the root layout: re-applies the stored pref after
 * hydration (belt-and-braces with the head script) and follows changes made
 * in OTHER tabs via `storage`.
 */
export function PixelThemeSync() {
  useEffect(() => {
    apply(readStored());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PIXEL_THEME_KEY) apply(readStored());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}
