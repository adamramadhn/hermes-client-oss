/**
 * Screen Wake Lock while hands-free voice is live (docs §6: immersive voice
 * is only realistic with the screen on). Best-effort and completely silent:
 * unsupported / denied / lost locks never change voice behavior — the screen
 * may simply sleep while hands-free keeps running.
 *
 * The browser releases the lock by itself when the tab hides; on the way back
 * to visible the holder re-acquires as long as the mode that wanted it is
 * still on (`wanted`). `release` is called by the phase lifecycle (hands-free
 * OFF / paused).
 */
export class WakeLockHolder {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;
  private acquiring = false;
  private bound = false;

  private ensureListener() {
    if (this.bound || typeof document === "undefined") return;
    this.bound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return; // browser dropped it
      if (this.wanted && !this.sentinel) void this.acquire();
    });
  }

  async acquire() {
    if (
      typeof navigator === "undefined" ||
      !navigator.wakeLock ||
      this.sentinel ||
      this.acquiring ||
      (typeof document !== "undefined" && document.visibilityState !== "visible")
    ) {
      return;
    }
    this.wanted = true;
    this.ensureListener();
    this.acquiring = true;
    try {
      this.sentinel = await navigator.wakeLock.request("screen");
      this.sentinel.addEventListener("release", () => {
        this.sentinel = null;
      });
    } catch {
      // Not supported / denied: hands-free works, the screen may sleep.
    } finally {
      this.acquiring = false;
    }
  }

  release() {
    this.wanted = false;
    const sentinel = this.sentinel;
    this.sentinel = null;
    try {
      void sentinel?.release().catch(() => {});
    } catch {
      // Already released.
    }
  }
}

/** Page-lifetime holder (hands-free is a per-page mode). */
export const wakeLockHolder = new WakeLockHolder();
