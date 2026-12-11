/**
 * Messages typed while the gateway is unreachable. Kept per session in
 * localStorage (text only — attachments need a live upload) and flushed in
 * order once the stream reports connected again.
 */
export interface OfflineItem {
  id: string;
  text: string;
  at: number;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const key = (sessionId: string) => `hc:offline-queue:${sessionId}`;
export const OFFLINE_QUEUE_MAX = 20;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadOfflineQueue(sessionId: string, store: Storage | null = storage()): OfflineItem[] {
  try {
    const raw = store?.getItem(key(sessionId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineItem =>
        !!item && typeof item.id === "string" && typeof item.text === "string" && typeof item.at === "number"
    );
  } catch {
    return [];
  }
}

export function saveOfflineQueue(sessionId: string, items: OfflineItem[], store: Storage | null = storage()) {
  try {
    if (items.length === 0) store?.removeItem(key(sessionId));
    else store?.setItem(key(sessionId), JSON.stringify(items));
  } catch {
    // Private mode / quota: the in-memory queue still works for this page.
  }
}

/** Append (trimmed, non-empty, capped). Returns the same array when nothing changed. */
export function enqueueOffline(items: OfflineItem[], text: string, at = Date.now()): OfflineItem[] {
  const clean = text.trim();
  if (!clean || items.length >= OFFLINE_QUEUE_MAX) return items;
  return [...items, { id: `off-${at}-${Math.random().toString(36).slice(2, 7)}`, text: clean, at }];
}

export function editOffline(items: OfflineItem[], id: string, text: string): OfflineItem[] {
  const clean = text.trim();
  if (!clean) return items.filter((item) => item.id !== id);
  return items.map((item) => (item.id === id ? { ...item, text: clean } : item));
}

export function removeOffline(items: OfflineItem[], id: string): OfflineItem[] {
  return items.filter((item) => item.id !== id);
}
