"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";
import { BUILD_CHECK_MS, isNewBuild, shouldAutoReload } from "@/lib/pwa/freshness";
import { documentVisible, idleMs, isBusy } from "@/lib/pwa/resume";

/** sessionStorage: the server build id we already auto-reloaded for (anti-loop). */
const RELOADED_FOR_KEY = "hermes:reloaded-for-build";
const BUILD_FETCH_TIMEOUT_MS = 10_000;

async function fetchServerBuildId(): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUILD_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch("/api/build-id", { cache: "no-store", signal: controller.signal });
    // Access login redirect / origin error page: unknown, not "new build".
    if (!response.ok || response.redirected) return null;
    const data = (await response.json()) as { buildId?: unknown };
    return typeof data.buildId === "string" && data.buildId ? data.buildId : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readReloadedFor(): string | null | undefined {
  try {
    return window.sessionStorage.getItem(RELOADED_FOR_KEY);
  } catch {
    return undefined; // storage unavailable
  }
}

function writeReloadedFor(id: string): boolean {
  try {
    window.sessionStorage.setItem(RELOADED_FOR_KEY, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers the network-first service worker and keeps the running bundle
 * honest (production only).
 *
 * Single source of truth for "a new version exists": the server build id
 * (`/api/build-id`). The id seen on mount is the baseline for this bundle;
 * a different id later (checked on resume, every minute while visible, and
 * whenever the SW reports updatefound/controllerchange) means a deploy
 * happened. SW events never notify on their own — they only trigger a
 * build-id check, so there is exactly one chip.
 *
 * On a new build: a "Versi baru tersedia — Muat ulang" chip; when nothing is
 * running (no streaming turn, no voice) and the user has been idle ≥20 s, an
 * automatic reload — at most once per server build id (sessionStorage).
 */
export function RegisterSW() {
  const enabled = process.env.NODE_ENV === "production";
  const baseline = useRef<string | null>(null);
  const checking = useRef(false);
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const [newBuildId, setNewBuildId] = useState<string | null>(null);

  const check = useCallback(async () => {
    if (!enabled || checking.current) return;
    checking.current = true;
    try {
      const id = await fetchServerBuildId();
      if (!id) return;
      if (baseline.current === null) {
        baseline.current = id;
        return;
      }
      setNewBuildId(isNewBuild(baseline.current, id) ? id : null);
    } finally {
      checking.current = false;
    }
  }, [enabled]);

  // Service worker registration + update signals.
  useEffect(() => {
    if (!enabled || !("serviceWorker" in navigator)) return;
    let cancelled = false;
    const onUpdateFound = () => void check();
    const onControllerChange = () => void check();

    const register = () => {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          if (cancelled) return;
          registration.current = reg;
          reg.addEventListener("updatefound", onUpdateFound);
        })
        .catch(() => {
          // Registration is best-effort.
        });
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", register);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      registration.current?.removeEventListener("updatefound", onUpdateFound);
    };
  }, [enabled, check]);

  // Baseline on mount, then periodic + on resume.
  useEffect(() => {
    void check();
  }, [check]);
  useVisibleInterval(() => void check(), BUILD_CHECK_MS, enabled);
  useOnResume(() => {
    void check();
    void registration.current?.update().catch(() => {
      // Offline / Access redirect on sw.js — try again next resume.
    });
  }, 10_000);

  // Safe auto-reload attempts while a new build is pending.
  const tryAutoReload = useCallback(() => {
    if (!newBuildId) return;
    const reloadedFor = readReloadedFor();
    if (reloadedFor === undefined) return; // no anti-loop storage → chip only
    const ok = shouldAutoReload({
      visible: documentVisible(),
      busy: isBusy(),
      idleMs: idleMs(),
      serverBuildId: newBuildId,
      reloadedFor,
    });
    if (!ok || !writeReloadedFor(newBuildId)) return;
    window.location.reload();
  }, [newBuildId]);
  useEffect(() => {
    tryAutoReload();
  }, [tryAutoReload]);
  useVisibleInterval(tryAutoReload, 5_000, newBuildId !== null);

  if (!newBuildId) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-[90] flex justify-center px-4"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 8px)" }}
    >
      <button
        type="button"
        onClick={() => {
          writeReloadedFor(newBuildId);
          window.location.reload();
        }}
        className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-border-strong bg-surface-1 px-3.5 py-2 text-[13px] font-medium text-text-primary shadow-lg touch-manipulation hover:bg-surface-2"
      >
        <RefreshCw aria-hidden className="size-3.5 shrink-0 text-accent-ink" />
        <span className="min-w-0 truncate">
          Versi baru tersedia — <span className="text-accent-ink">Muat ulang</span>
        </span>
      </button>
    </div>
  );
}
