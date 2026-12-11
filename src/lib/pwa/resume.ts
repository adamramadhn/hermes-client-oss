"use client";

/**
 * One shared set of DOM listeners for "the app came back": an installed PWA
 * reopened from recents is usually resumed from memory (no reload, no
 * remount), so anything fetched on mount alone stays as old as the process.
 *
 * Triggers: visibilitychange → visible, window focus, pageshow with
 * persisted=true (bfcache restore), and online. Each listener receives how
 * long the document was hidden so callers can decide to reopen sockets.
 *
 * Also tracks app-wide "busy" (turn streaming, voice) and the last user
 * activity, for the safe auto-reload on a new build.
 */
import type { ResumeKind } from "@/lib/pwa/freshness";

export interface ResumeInfo {
  kind: ResumeKind;
  /** How long the document was hidden before this resume (0 if unknown). */
  hiddenMs: number;
}

type Listener = (info: ResumeInfo) => void;

const listeners = new Set<Listener>();
let installed = false;
let hiddenAt: number | null = null;
let lastActivityAt = Date.now();
const busyKeys = new Set<string>();

function isVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function emit(kind: ResumeKind) {
  if (!isVisible()) return;
  const hiddenMs = hiddenAt === null ? 0 : Date.now() - hiddenAt;
  // Whichever resume signal lands first (focus can beat visibilitychange)
  // carries the hidden duration; later ones in the same resume see 0.
  hiddenAt = null;
  for (const listener of [...listeners]) {
    try {
      listener({ kind, hiddenMs });
    } catch {
      // One broken subscriber must not starve the others.
    }
  }
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  if (!isVisible()) hiddenAt = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    emit("visible");
  });
  window.addEventListener("focus", () => emit("focus"));
  window.addEventListener("pageshow", (event) => {
    if ((event as PageTransitionEvent).persisted) emit("pageshow");
  });
  window.addEventListener("online", () => emit("online"));
  const touch = () => {
    lastActivityAt = Date.now();
  };
  for (const type of ["pointerdown", "keydown", "input", "wheel", "touchmove"] as const) {
    window.addEventListener(type, touch, { passive: true, capture: true });
  }
  window.addEventListener("scroll", touch, { passive: true, capture: true });
}

export function subscribeResume(listener: Listener): () => void {
  install();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function documentVisible(): boolean {
  return isVisible();
}

/** Record a send / stream frame / explicit interaction. */
export function markActivity(): void {
  lastActivityAt = Date.now();
}

export function idleMs(): number {
  install();
  return Date.now() - lastActivityAt;
}

export function setBusy(key: string, on: boolean): void {
  if (on === busyKeys.has(key)) return;
  if (on) busyKeys.add(key);
  else busyKeys.delete(key);
  // Start and end of a turn / recording both count as activity: the idle
  // clock for an auto-reload starts when the stream stops, not before.
  markActivity();
}

export function isBusy(): boolean {
  return busyKeys.size > 0;
}
