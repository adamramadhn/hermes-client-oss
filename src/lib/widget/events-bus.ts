/**
 * Tiny change bus between the gateway activity tracker (lib/gateway/
 * activity-server.ts) and the widget SSE hub. Imports nothing, so the
 * tracker can signal without pulling widget code in (no import cycle).
 * Survives module re-evaluation via globalThis.
 */
type Listener = () => void;

const store = globalThis as typeof globalThis & { __hermesWidgetBus?: Set<Listener> };

function listeners(): Set<Listener> {
  store.__hermesWidgetBus ??= new Set();
  return store.__hermesWidgetBus;
}

/** Something the widget shows may have changed. Cheap: listeners coalesce. */
export function notifyWidgetSubscribers(): void {
  for (const listener of listeners()) {
    try {
      listener();
    } catch {
      // A broken listener must never break the gateway event loop.
    }
  }
}

export function onWidgetChange(listener: Listener): () => void {
  listeners().add(listener);
  return () => listeners().delete(listener);
}
