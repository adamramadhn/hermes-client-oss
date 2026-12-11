/* Chat auto-follow: pure helpers behind useScrollFollow (no DOM, testable).
 *
 * Follow = the viewport is pinned to the bottom and new content keeps it
 * there. Detached = the user scrolled away; nothing moves the viewport until
 * they come back (manually or via the "N pembaruan baru" pill). */

/** Within this many px of the bottom counts as "at the bottom" (re-follow). */
export const FOLLOW_THRESHOLD_PX = 120;

export function distanceFromBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): number {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
}

export function isNearBottom(distance: number, threshold = FOLLOW_THRESHOLD_PX): boolean {
  return distance <= threshold;
}

/** What one scroll event means for follow mode. */
export type ScrollVerdict = "detach" | "follow" | "keep";

/**
 * Classify a scroll event.
 * - Only USER-driven upward movement detaches — even inside the threshold, so
 *   a slow drag up during fast streaming can escape (otherwise every token
 *   would pin it back before it ever left the 120px zone). Checked BEFORE the
 *   programmatic guard: our own scrolls only ever move down, and during fast
 *   streaming the guard is up almost every frame.
 * - Otherwise programmatic scrolls (our pin / smooth jump) change nothing.
 * - Landing near the bottom (user or layout) resumes follow.
 * - A non-user upward jump (content shrank, scrollTop clamped) is ignored.
 */
export function classifyScroll(input: {
  programmatic: boolean;
  userInput: boolean;
  prevTop: number;
  top: number;
  distance: number;
  threshold?: number;
}): ScrollVerdict {
  const movedUp = input.top < input.prevTop - 1;
  if (movedUp && input.userInput) return "detach";
  if (input.programmatic) return "keep";
  if (isNearBottom(input.distance, input.threshold)) return movedUp ? "keep" : "follow";
  return "keep";
}

/**
 * The parts of the timeline that each build one visible "update". Counted
 * per event, never per token: a message landing, a turn starting, a tool step
 * finishing, an approval/clarify card appearing, a queued chip arriving.
 */
export interface UpdateSnapshot {
  messages: number;
  /** 1 while a live turn (streaming or tool activity) is on screen. */
  turn: number;
  /** Finished (non-running) tool steps of the live turn. */
  steps: number;
  approvals: number;
  clarifies: number;
  queued: number;
}

export const EMPTY_SNAPSHOT: UpdateSnapshot = { messages: 0, turn: 0, steps: 0, approvals: 0, clarifies: 0, queued: 0 };

/**
 * New updates between two snapshots: the sum of each part's growth. Shrinks
 * (turn ends, card answered, chip sent) count 0 — the growth that replaces
 * them (the settled message) is what the user hasn't seen.
 */
export function countNewUpdates(prev: UpdateSnapshot, next: UpdateSnapshot): number {
  let total = 0;
  for (const key of Object.keys(next) as (keyof UpdateSnapshot)[]) {
    total += Math.max(0, next[key] - prev[key]);
  }
  return total;
}

export function sameSnapshot(a: UpdateSnapshot, b: UpdateSnapshot): boolean {
  return (Object.keys(a) as (keyof UpdateSnapshot)[]).every((key) => a[key] === b[key]);
}

/** Pill copy: "1 pembaruan baru", "9+ pembaruan baru"; 0 = jump-only label. */
export function updatesLabel(count: number): string {
  if (count <= 0) return "Ke pesan terbaru";
  return `${count > 9 ? "9+" : count} pembaruan baru`;
}
