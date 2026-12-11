"use client";

import { useEffect, useState } from "react";

import {
  PALETTE_KEY,
  defaultPalettes,
  parsePalettes,
  serializePalettes,
  type PaletteSet,
} from "@/lib/mascot/engine";

/** Same-tab change signal (`storage` only fires in OTHER tabs). */
export const PALETTE_EVENT = "maskot-palette-change";

function readStored(): PaletteSet {
  try {
    return parsePalettes(window.localStorage.getItem(PALETTE_KEY));
  } catch {
    return defaultPalettes();
  }
}

/**
 * Palettes from localStorage `maskot-palette-v1` (demo format), defaulting to
 * the approved defaults. Reactive to writes from other tabs (`storage`) and
 * from this tab via writePalettes().
 */
export function useMascotPalettes(): PaletteSet {
  // SSR + first client render use defaults; storage is read after mount.
  const [palettes, setPalettes] = useState<PaletteSet>(defaultPalettes);
  useEffect(() => {
    setPalettes(readStored());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PALETTE_KEY) setPalettes(readStored());
    };
    const onLocal = () => setPalettes(readStored());
    window.addEventListener("storage", onStorage);
    window.addEventListener(PALETTE_EVENT, onLocal);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(PALETTE_EVENT, onLocal);
    };
  }, []);
  return palettes;
}

/** Persist palettes in the shared format (removes the key when all default). */
export function writePalettes(set: PaletteSet): void {
  try {
    const raw = serializePalettes(set);
    if (raw === null) window.localStorage.removeItem(PALETTE_KEY);
    else window.localStorage.setItem(PALETTE_KEY, raw);
  } catch {
    // Storage blocked: the change lives for this session only.
  }
  window.dispatchEvent(new Event(PALETTE_EVENT));
}
