/** Unsent composer text, per session, in localStorage. Best effort only. */
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const key = (id: string) => `hc:draft:${id}`;
/** Beyond this the draft is probably a paste we shouldn't hoard. */
export const DRAFT_MAX = 20_000;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadDraft(id: string, store: Storage | null = storage()): string {
  try {
    return store?.getItem(key(id)) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(id: string, text: string, store: Storage | null = storage()) {
  try {
    if (!text.trim() || text.length > DRAFT_MAX) store?.removeItem(key(id));
    else store?.setItem(key(id), text);
  } catch {
    // Quota / private mode: drafts are a convenience.
  }
}
