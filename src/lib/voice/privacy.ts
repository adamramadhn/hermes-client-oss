"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Private STT mode (voice untuk percakapan sensitif). When enabled, the
 * composer mic routes to the local faster-whisper microservice on the VPS
 * (audio never leaves the machine) instead of the gateway's Groq path —
 * consciously slower, so the transcribing chip shows honest elapsed time.
 *
 * Persisted in localStorage `hermes.privacy` as {"mode":boolean,"model":...}.
 * Every mounted listener (settings sheet, composer, hands-free) re-renders
 * on change, including cross-tab edits via the storage event.
 *
 * SOFT-PAUSE: starting hands-free pauses private mode for that session only
 * (`pausePrivacy`) instead of hard-blocking it; exiting hands-free resumes
 * (`resumePrivacy`). The pause is in-memory — a reload counts as exit, so
 * private mode is always back after a reload. The stored preference is never
 * touched by the pause, and the settings row shows a "Dijeda" state while it
 * is active so the live STT path is never a mystery.
 */
export type PrivacyModel = "small" | "turbo";

export interface PrivacySettings {
  mode: boolean;
  model: PrivacyModel;
}

export const PRIVACY_STORAGE_KEY = "hermes.privacy";
export const PRIVACY_CHANGED_EVENT = "hermes:privacy-changed";

export const PRIVACY_DEFAULT: PrivacySettings = { mode: false, model: "small" };

export const PRIVACY_MODEL_LABEL: Record<PrivacyModel, string> = {
  small: "small (±22 d)",
  turbo: "turbo (±36-50 d)",
};

function parse(raw: string | null): PrivacySettings {
  if (!raw) return PRIVACY_DEFAULT;
  try {
    const value = JSON.parse(raw) as Partial<PrivacySettings>;
    return {
      mode: value.mode === true,
      model: value.model === "turbo" ? "turbo" : "small",
    };
  } catch {
    return PRIVACY_DEFAULT;
  }
}

export function loadPrivacy(): PrivacySettings {
  if (typeof window === "undefined") return PRIVACY_DEFAULT;
  try {
    return parse(window.localStorage.getItem(PRIVACY_STORAGE_KEY));
  } catch {
    return PRIVACY_DEFAULT;
  }
}

/* ---------------- soft-pause overlay (session-only) ---------------- */

let paused = false;

export function pausePrivacy(): void {
  if (paused) return;
  paused = true;
  refresh();
}

export function resumePrivacy(): void {
  if (!paused) return;
  paused = false;
  refresh();
}

export function isPrivacyPaused(): boolean {
  return paused;
}

/* ---------------- store ---------------- */

const listeners = new Set<() => void>();
let snapshot: { stored: PrivacySettings; paused: boolean } | null = null;
let storageBound = false;

function refresh() {
  snapshot = { stored: loadPrivacy(), paused };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageBound && typeof window !== "undefined") {
    storageBound = true;
    window.addEventListener("storage", (event) => {
      if (event.key === PRIVACY_STORAGE_KEY) refresh();
    });
  }
  return () => listeners.delete(listener);
}

function getSnapshot(): { stored: PrivacySettings; paused: boolean } {
  if (snapshot === null) snapshot = { stored: loadPrivacy(), paused };
  return snapshot;
}

function getServerSnapshot(): { stored: PrivacySettings; paused: boolean } {
  return { stored: PRIVACY_DEFAULT, paused: false };
}

export function savePrivacy(next: PrivacySettings): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PRIVACY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage disabled — keep the in-memory value for this session.
    }
  }
  refresh();
}

export interface PrivacyHook {
  /** Stored preference (localStorage) — survives reloads. */
  stored: PrivacySettings;
  /** Effective STT routing: stored.mode AND not paused. */
  mode: boolean;
  /** Soft-pause active (hands-free session). */
  paused: boolean;
  /**
   * Persist a preference change. An explicit `mode` also lifts the pause:
   * the user overriding the toggle wins over the hands-free session.
   */
  set: (patch: Partial<PrivacySettings>) => void;
}

export function usePrivacySettings(): PrivacyHook {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const set = useCallback((patch: Partial<PrivacySettings>) => {
    const current = getSnapshot().stored;
    savePrivacy({
      mode: patch.mode ?? current.mode,
      model: patch.model ?? current.model,
    });
    if (patch.mode !== undefined && paused) resumePrivacy();
  }, []);
  return {
    stored: snap.stored,
    mode: snap.stored.mode && !snap.paused,
    paused: snap.paused,
    set,
  };
}
