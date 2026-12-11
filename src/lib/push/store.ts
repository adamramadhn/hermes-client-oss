/**
 * SERVER-ONLY Web Push subscription store:
 * <HERMES_HOME>/vault/pwa-push-subs.json (file 600, dir 700), an array of
 * {endpoint, keys:{auth, p256dh}, added_at} deduped by endpoint.
 * Writes are serialized in-process and land atomically (tmp + rename).
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";

export interface StoredSubscription {
  endpoint: string;
  keys: { auth: string; p256dh: string };
  added_at: string;
}

/** Dihitung per panggilan: HERMES_HOME tidak sah → operasi gagal (bukan import yang meledak). */
const vaultPaths = () => {
  const dir = vaultDir();
  return { dir, file: path.join(dir, "pwa-push-subs.json") };
};

let chain: Promise<unknown> = Promise.resolve();
/** Run `task` after every earlier store operation (read-modify-write safety). */
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task);
  chain = next.catch(() => undefined);
  return next;
}

async function readAll(): Promise<StoredSubscription[]> {
  try {
    const parsed = JSON.parse(await readFile(vaultPaths().file, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStored);
  } catch {
    return [];
  }
}

async function writeAll(subs: StoredSubscription[]): Promise<void> {
  const { dir, file } = vaultPaths();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(subs, null, 2), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

function isStored(value: unknown): value is StoredSubscription {
  const v = value as StoredSubscription;
  return (
    !!v &&
    typeof v.endpoint === "string" &&
    typeof v.keys?.auth === "string" &&
    typeof v.keys?.p256dh === "string"
  );
}

/** Validate a browser PushSubscription.toJSON() body. */
export function parseSubscription(body: unknown): Omit<StoredSubscription, "added_at"> | null {
  const b = body as { endpoint?: unknown; keys?: { auth?: unknown; p256dh?: unknown } } | null;
  if (!b || typeof b.endpoint !== "string" || !/^https:\/\//.test(b.endpoint) || b.endpoint.length > 2048) {
    return null;
  }
  const auth = b.keys?.auth;
  const p256dh = b.keys?.p256dh;
  if (typeof auth !== "string" || typeof p256dh !== "string" || auth.length > 512 || p256dh.length > 512) {
    return null;
  }
  return { endpoint: b.endpoint, keys: { auth, p256dh } };
}

export function listSubscriptions(): Promise<StoredSubscription[]> {
  return serialized(readAll);
}

export function upsertSubscription(sub: Omit<StoredSubscription, "added_at">): Promise<number> {
  return serialized(async () => {
    const subs = await readAll();
    const existing = subs.find((s) => s.endpoint === sub.endpoint);
    const next = existing
      ? subs.map((s) => (s.endpoint === sub.endpoint ? { ...s, keys: sub.keys } : s))
      : [...subs, { ...sub, added_at: new Date().toISOString() }];
    await writeAll(next);
    return next.length;
  });
}

export function removeSubscriptions(endpoints: string[]): Promise<number> {
  if (endpoints.length === 0) return Promise.resolve(-1);
  return serialized(async () => {
    const drop = new Set(endpoints);
    const subs = await readAll();
    const next = subs.filter((s) => !drop.has(s.endpoint));
    if (next.length !== subs.length) await writeAll(next);
    return next.length;
  });
}
