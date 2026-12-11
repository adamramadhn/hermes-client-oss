/**
 * "Barge-in suara" preference (voice barge-in while a reply plays, hands-free
 * mode). Default OFF: OFF = exactly the old behavior (mic track disabled
 * during playback). Persisted in localStorage `hermes:voice-barge-in`,
 * mirroring the voice-style pref pattern (plain key + change event).
 */
export const BARGE_IN_PREF_KEY = "hermes:voice-barge-in";
export const BARGE_IN_PREF_EVENT = "hermes:voice-barge-in-changed";

export function getBargeInEnabled(): boolean {
  try {
    return window.localStorage.getItem(BARGE_IN_PREF_KEY) === "on";
  } catch {
    return false;
  }
}

export function setBargeInEnabled(on: boolean) {
  try {
    window.localStorage.setItem(BARGE_IN_PREF_KEY, on ? "on" : "off");
  } catch {
    // Storage disabled — the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(BARGE_IN_PREF_EVENT));
}
