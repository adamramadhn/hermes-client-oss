"use client";

/**
 * Shared Web Push subscription flow (VAPID), used by the chat-header bell,
 * the settings sheet, and the once-per-browser auto-enable in the root
 * layout. Single source of truth for:
 *   - the persisted user preference (`hermes:push:pref`: "on" | "off" |
 *     "blocked") — "off" is respected forever, auto-enable never re-fires;
 *   - SW registration with the register-race fixed: `serviceWorker.ready`
 *     (bounded) instead of a bare getRegistration() that returns null while
 *     the worker is still registering;
 *   - enable/disable around /api/gw/push/*.
 */

export const PUSH_PREF_KEY = "hermes:push:pref";

export type PushPref = "on" | "off" | "blocked";

export function readPushPref(): PushPref | null {
  try {
    const value = window.localStorage.getItem(PUSH_PREF_KEY);
    return value === "on" || value === "off" || value === "blocked" ? value : null;
  } catch {
    return null;
  }
}

export function writePushPref(pref: PushPref): void {
  try {
    window.localStorage.setItem(PUSH_PREF_KEY, pref);
  } catch {
    // Storage disabled — the session keeps working, just not persisted.
  }
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * The ACTIVE registration, however long the worker takes to spin up.
 * `serviceWorker.ready` resolves only once a worker controls the page, so
 * reading the subscription through it never sees the not-yet-registered race.
 * Bounded: a broken SW must not hang a bell on "loading" forever.
 */
export async function pushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const raced = await Promise.race([
    navigator.serviceWorker.ready.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
  ]);
  if (raced) return raced;
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  try {
    return await navigator.serviceWorker.register("/sw.js");
  } catch {
    return null;
  }
}

export async function getPushSubscription(): Promise<PushSubscription | null> {
  const reg = await pushRegistration();
  if (!reg) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; reason?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as { ok: boolean; reason?: string };
  } catch {
    return { ok: false, reason: "network error" };
  }
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Ask (when needed), subscribe, register the subscription server-side.
 * Resolves false with the reason already toasted when `onNotice` is given;
 * the auto-enable path passes no sink and stays silent.
 */
export async function enablePush(
  onNotice?: (message: string) => void
): Promise<boolean> {
  if (!pushSupported()) {
    onNotice?.("Push needs the installed app. Add Hermes to your Home Screen first.");
    return false;
  }
  const permission =
    Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    if (permission === "denied") writePushPref("blocked");
    onNotice?.(
      permission === "denied"
        ? "Notifications are blocked. Allow them in site settings."
        : "Notifications not enabled"
    );
    return false;
  }
  const reg = await pushRegistration();
  if (!reg) {
    onNotice?.("Service worker unavailable");
    return false;
  }
  let publicKey = "";
  try {
    const response = await fetch("/api/gw/push/vapid", { cache: "no-store" });
    const data = (await response.json()) as { ok: boolean; publicKey?: string; reason?: string };
    if (!data.ok || !data.publicKey) {
      onNotice?.(`Push unavailable: ${data.reason ?? "no key"}`);
      return false;
    }
    publicKey = data.publicKey;
  } catch {
    onNotice?.("Push unavailable: network error");
    return false;
  }
  try {
    await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }));
    const saved = await postJson("/api/gw/push/subscribe", sub.toJSON());
    if (!saved.ok) {
      onNotice?.(`Could not save subscription: ${saved.reason ?? "error"}`);
      return false;
    }
    return true;
  } catch {
    onNotice?.("Could not subscribe to push");
    return false;
  }
}

/** Unsubscribe here and at the gateway, and remember the user's choice. */
export async function disablePush(onNotice?: (message: string) => void): Promise<void> {
  writePushPref("off");
  const reg = await pushRegistration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (sub) {
    await postJson("/api/gw/push/unsubscribe", { endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => false);
  }
  onNotice?.("Push notifications off");
}

let attempted = false;

/**
 * Auto-enable, once per browser (guarded by the persisted pref):
 *   pref "off"/"blocked" → respect, never nag.
 *   permission denied    → remember "blocked", never nag.
 *   pref unset + default → prompt once; granted → subscribe → pref "on".
 *   pref unset + granted → subscribe silently (no prompt) → pref "on".
 *   pref "on"            → repair a dropped subscription silently.
 * All failures are silent: a page load must never toast-spam.
 */
export async function maybeAutoEnablePush(): Promise<void> {
  if (attempted) return;
  attempted = true;
  if (!pushSupported()) return;
  if (typeof Notification === "undefined") return;

  const pref = readPushPref();
  if (pref === "off" || pref === "blocked") return;

  if (Notification.permission === "denied") {
    writePushPref("blocked");
    return;
  }

  const reg = await pushRegistration();
  if (!reg) return;
  const sub = await reg.pushManager.getSubscription().catch(() => null);

  if (pref === "on") {
    if (!sub && Notification.permission === "granted") await enablePush();
    return;
  }

  if (Notification.permission === "granted") {
    if (!sub) await enablePush();
    writePushPref("on");
    return;
  }

  // Unset pref + "default" permission: ask exactly once, right after load.
  const result = await Notification.requestPermission();
  if (result === "granted") {
    const ok = await enablePush();
    if (ok) writePushPref("on");
  } else if (result === "denied") {
    writePushPref("blocked");
  }
  // Dismissed ("default"): pref stays unset — retried on the next visit.
}
