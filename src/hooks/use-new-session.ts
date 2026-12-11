"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { announceSessionsChanged, createProxySession } from "@/lib/gateway/client";

/** Clicks within this window after a finished create are ignored (double-tap). */
const COOLDOWN_MS = 800;
/** A request that has not settled by then is abandoned so `finally` always runs. */
const REQUEST_TIMEOUT_MS = 15_000;
/** Pending markers older than this are stale (the page reloaded mid-request). */
const PENDING_TTL_MS = 30_000;

const PENDING_KEY = "hermes:new-session:pending";
const CREATED_KEY = "hermes:new-session:created";

/**
 * Pull-to-refresh can reload the page mid-request. sessionStorage survives
 * that reload, so the in-flight marker (and the id we just created) can be
 * recognised and cleared instead of leaving the button stuck on "Membuat…".
 */
function readStored(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Storage disabled / full — the flow still works without it.
  }
}

function clearStored(key: string) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

/** Drop the pending marker when it is stale; a reload can never unstick less. */
function clearStalePending() {
  const raw = readStored(PENDING_KEY);
  if (raw !== null && Date.now() - Number(raw) > PENDING_TTL_MS) clearStored(PENDING_KEY);
}

/**
 * Shared "New session" flow for the mobile footer, the desktop rail, and the
 * /new composer command. The server assigns a unique default title when the
 * requested one is blank/generic (the gateway de-duplicates by title — a
 * constant title would return the SAME session id every time); the client
 * only navigates.
 */
export function useNewSession(options?: { onToast?: (message: string) => void }) {
  const onToast = options?.onToast;
  const router = useRouter();
  const pathname = usePathname();
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const lastCompletedAt = useRef(0);
  const inFlight = useRef(false);

  const clearToast = useCallback(() => setToast(null), []);

  // A reload left a marker behind: clear it (and the redirect flag) so the
  // button is usable immediately and the create is not repeated.
  useEffect(() => {
    clearStalePending();
    if (readStored(CREATED_KEY) !== null) clearStored(CREATED_KEY);
  }, []);

  const showToast = useCallback(
    (message: string) => {
      if (onToast) onToast(message);
      else setToast(message);
    },
    [onToast]
  );

  const start = useCallback(
    async (title?: string) => {
      if (inFlight.current || Date.now() - lastCompletedAt.current < COOLDOWN_MS) return;
      inFlight.current = true;
      setCreating(true);
      writeStored(PENDING_KEY, String(Date.now()));

      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        // Blank/generic titles fall through: the server replaces them with a
        // unique default instead of handing back an existing session.
        const requestedTitle = title?.trim();
        const result = await createProxySession(requestedTitle || undefined, controller.signal);
        if (!result.ok || !result.data?.session_id) {
          if (!result.ok) console.error("New session failed:", result.reason);
          showToast("Gagal membuat sesi — coba lagi");
          return;
        }

        const sessionId = result.data.session_id;
        writeStored(CREATED_KEY, sessionId);
        clearStored(PENDING_KEY);
        const href = `/s/${encodeURIComponent(sessionId)}`;
        announceSessionsChanged();

        // Same id the route already shows → nothing to do but repaint.
        if (pathname === href) {
          clearStored(CREATED_KEY);
          showToast("Sesi ini sudah terbuka");
          router.refresh();
          return;
        }

        router.push(href);
        if (pathname === "/") router.refresh();
        clearStored(CREATED_KEY);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          console.error("New session failed:", error);
        }
        showToast("Gagal membuat sesi — coba lagi");
      } finally {
        window.clearTimeout(timer);
        clearStored(PENDING_KEY);
        inFlight.current = false;
        lastCompletedAt.current = Date.now();
        setCreating(false);
      }
    },
    [pathname, router, showToast]
  );

  return { creating, start, toast, clearToast };
}
