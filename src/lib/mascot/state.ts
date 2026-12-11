/**
 * Composer mascot state resolution — pure, so the priority rule is testable.
 *
 * Priority (highest first): error > sukses > pikir/kerja > tanya > duduk/tidur.
 * - error  : last turn finished with status "error"; held until a new send or
 *            a new turn starts (the caller clears `outcome`).
 * - sukses : last turn completed OK, for SUKSES_MS after it finished.
 * - kerja  : a tool step is running inside the live turn (beats pikir).
 * - pikir  : a turn is running / streaming.
 * - tanya  : an approval or clarify prompt waits for the user.
 * - tidur  : idle with no activity for longer than SLEEP_AFTER_MS.
 * - duduk  : default idle.
 */
import type { MascotState } from "@/lib/mascot/engine";

export const SUKSES_MS = 1500;
export const SLEEP_AFTER_MS = 5 * 60_000;

export interface MascotInputs {
  /** Turn running or streaming (existing `streaming || liveTurn`). */
  working: boolean;
  /** A tool step is currently running in the live turn. */
  toolRunning: boolean;
  /** Approval/clarify prompts awaiting the user. */
  asking: boolean;
  /** Most recent turn outcome; null once cleared (new send / new turn). */
  outcome: { kind: "complete" | "error"; at: number } | null;
  /** Last user/turn activity timestamp (ms). */
  lastActivityAt: number;
}

export const MASCOT_PRIORITY: readonly MascotState[] = ["error", "sukses", "kerja", "pikir", "tanya", "tidur", "duduk"];

export function resolveMascotState(input: MascotInputs, now: number): MascotState {
  if (input.outcome?.kind === "error") return "error";
  if (input.outcome?.kind === "complete" && now - input.outcome.at < SUKSES_MS) return "sukses";
  if (input.working) return input.toolRunning ? "kerja" : "pikir";
  if (input.asking) return "tanya";
  if (now - input.lastActivityAt >= SLEEP_AFTER_MS) return "tidur";
  return "duduk";
}

/**
 * Milliseconds until the resolved state can change on its own (sukses expiry
 * or falling asleep), or null when only an input change can move it.
 */
export function nextTransitionIn(input: MascotInputs, now: number): number | null {
  const state = resolveMascotState(input, now);
  if (state === "sukses" && input.outcome) return Math.max(0, SUKSES_MS - (now - input.outcome.at));
  if (state === "duduk") return Math.max(0, SLEEP_AFTER_MS - (now - input.lastActivityAt));
  return null;
}
