
"use client";

import { useSyncExternalStore } from "react";

import { INSTALL_CHANGE_EVENT as CHANGE_EVENT } from "@/components/pwa/install-capture";

/**
 * `beforeinstallprompt` fires roughly once per document — often before React
 * hydrates, or while the user is on a page without the install UI. An inline
 * script in the root layout (INSTALL_CAPTURE_SCRIPT) captures it into
 * `window.__hermesBip` immediately; this hook exposes it to any component.
 */
export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallState = { prompt: InstallPromptEvent | null; installed: boolean };

declare global {
  interface Window {
    __hermesBip?: InstallPromptEvent | null;
    __hermesInstalled?: boolean;
  }
}


const SERVER_STATE: InstallState = { prompt: null, installed: false };
let cached: InstallState = SERVER_STATE;

function getSnapshot(): InstallState {
  const prompt = window.__hermesBip ?? null;
  const installed =
    Boolean(window.__hermesInstalled) ||
    window.matchMedia("(display-mode: standalone)").matches;
  if (prompt !== cached.prompt || installed !== cached.installed) {
    cached = { prompt, installed };
  }
  return cached;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

/** The captured install prompt (null when unavailable/installed) + a trigger. */
export function useInstallPrompt() {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => SERVER_STATE);
  const canInstall = Boolean(state.prompt) && !state.installed;
  const promptInstall = () => {
    const event = window.__hermesBip;
    if (!event) return;
    // A prompt can only be shown once; drop it so the entry disappears.
    window.__hermesBip = null;
    window.dispatchEvent(new Event(CHANGE_EVENT));
    void event.prompt();
  };
  return { canInstall, promptInstall };
}
