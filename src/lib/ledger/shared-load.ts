/**
 * Satu request bersama untuk banyak pemakai (chip beranda + rail memuat
 * ringkasan yang sama, resume memicu keduanya sekaligus). Pola sama dengan
 * acquireSessionsLoad di use-gateway-sessions.ts: dibatalkan saat timeout
 * atau saat semua pemakai sudah lepas.
 */
export function createSharedLoad<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): () => { promise: Promise<T>; release: () => void } {
  let shared: { promise: Promise<T>; controller: AbortController; waiters: number } | null = null;

  return () => {
    if (!shared) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const entry = {
        controller,
        waiters: 0,
        promise: fetcher(controller.signal).finally(() => {
          clearTimeout(timer);
          if (shared === entry) shared = null;
        }),
      };
      shared = entry;
    }
    const entry = shared;
    entry.waiters += 1;
    let released = false;
    return {
      promise: entry.promise,
      release: () => {
        if (released) return;
        released = true;
        entry.waiters -= 1;
        if (entry.waiters <= 0 && shared === entry) {
          shared = null;
          entry.controller.abort();
        }
      },
    };
  };
}
