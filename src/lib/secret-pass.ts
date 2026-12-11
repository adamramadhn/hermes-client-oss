"use client";

/**
 * Kata sandi tampilan untuk info sensitif di respons chat.
 *
 * Hanya SHA-256 hash yang disimpan (localStorage `hermes:secret:pass-hash`);
 * password mentah tidak pernah disimpan, di-log, atau dikirim ke gateway.
 * Ini KUNCI TAMPILAN di UI, bukan enkripsi — teks tetap ada di transcript.
 *
 * Verifikasi pakai Web Crypto (`crypto.subtle`) — butuh secure context
 * (https/localhost). Rate limit sederhana: 5× gagal → cooldown 30 detik
 * (in-memory, reset saat reload).
 */

export const SECRET_PASS_STORAGE_KEY = "hermes:secret:pass-hash";
export const SECRET_PASS_CHANGED_EVENT = "hermes:secret-pass-changed";
export const PASS_MIN_LENGTH = 4;
export const AUTH_FAIL_LIMIT = 5;
export const AUTH_COOLDOWN_MS = 30_000;

export type KeyValueStore = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

function defaultStore(): KeyValueStore | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function loadPassHash(store: KeyValueStore | null = defaultStore()): string | null {
  try {
    return store?.getItem(SECRET_PASS_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function hasPass(store: KeyValueStore | null = defaultStore()): boolean {
  return !!loadPassHash(store);
}

function emitChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SECRET_PASS_CHANGED_EVENT));
}

export function storePassHash(hash: string, store: KeyValueStore | null = defaultStore()): void {
  store?.setItem(SECRET_PASS_STORAGE_KEY, hash);
  emitChanged();
}

export function clearStoredPass(store: KeyValueStore | null = defaultStore()): void {
  store?.removeItem(SECRET_PASS_STORAGE_KEY);
  emitChanged();
}

export type PassResult = { ok: true } | { ok: false; reason: "too-short" | "storage" | "wrong-old" };

export async function setSecretPass(
  input: string,
  store: KeyValueStore | null = defaultStore()
): Promise<PassResult> {
  if (input.length < PASS_MIN_LENGTH) return { ok: false, reason: "too-short" };
  if (!store) return { ok: false, reason: "storage" };
  try {
    storePassHash(await sha256Hex(input), store);
  } catch {
    return { ok: false, reason: "storage" };
  }
  resetAuthFailures();
  return { ok: true };
}

/** Raw hash check — tanpa rate limit. UI harus pakai `verifyPass`. */
export async function isPass(input: string, hash: string): Promise<boolean> {
  return timingSafeEqual(await sha256Hex(input), hash);
}

/** Verifikasi dengan rate limit (5× salah → cooldown 30 detik). */
export async function verifyPass(
  input: string,
  store: KeyValueStore | null = defaultStore()
): Promise<boolean> {
  if (authCooldownRemaining() > 0) return false;
  const hash = loadPassHash(store);
  const ok = !!hash && (await isPass(input, hash));
  if (ok) {
    resetAuthFailures();
    return true;
  }
  registerAuthFailure();
  return false;
}

export async function changeSecretPass(
  oldInput: string,
  newInput: string,
  store: KeyValueStore | null = defaultStore()
): Promise<PassResult> {
  if (!(await verifyPass(oldInput, store))) return { ok: false, reason: "wrong-old" };
  return setSecretPass(newInput, store);
}

export async function removeSecretPass(
  oldInput: string,
  store: KeyValueStore | null = defaultStore()
): Promise<boolean> {
  if (!(await verifyPass(oldInput, store))) return false;
  clearStoredPass(store);
  return true;
}

/* ------------------------------------------------------------------ */
/* Rate limit (in-memory — reset saat reload)                          */
/* ------------------------------------------------------------------ */

let authFailures = 0;
let authCooldownUntil = 0;

/** Catat satu kegagalan; returns sisa cooldown ms (0 = tidak di-cooldown). */
export function registerAuthFailure(now = Date.now()): number {
  if (authCooldownUntil > now) return authCooldownUntil - now;
  authFailures += 1;
  if (authFailures >= AUTH_FAIL_LIMIT) {
    authCooldownUntil = now + AUTH_COOLDOWN_MS;
    authFailures = 0;
  }
  return Math.max(0, authCooldownUntil - now);
}

export function authCooldownRemaining(now = Date.now()): number {
  return Math.max(0, authCooldownUntil - now);
}

export function resetAuthFailures(): void {
  authFailures = 0;
  authCooldownUntil = 0;
}
