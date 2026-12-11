"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  classifyScroll,
  countNewUpdates,
  distanceFromBottom,
  sameSnapshot,
  type UpdateSnapshot,
} from "@/lib/chat/scroll-follow";

/** After the last touch/wheel/key, scroll events still count as the user's
 *  (momentum fling on Android/iOS keeps scrolling after touchend). */
const USER_INPUT_WINDOW_MS = 1200;
/** Safety net if a smooth jump never reaches the bottom (interrupted). */
const SMOOTH_TIMEOUT_MS = 1500;

export interface FollowPill {
  visible: boolean;
  /** New updates while detached; 0 = jump-only ("Ke pesan terbaru"). */
  count: number;
}

const HIDDEN: FollowPill = { visible: false, count: 0 };

/**
 * Chat auto-follow for a Radix ScrollArea.
 *
 * Mode + counter live in refs (scroll handlers never re-render); React state
 * holds only the pill, updated when its visible shape actually changes.
 *
 * - `containerRef`: an ancestor of the ScrollArea (viewport is looked up by
 *   `[data-slot=scroll-area-viewport]`).
 * - `contentRef`: the timeline element; its growth (tokens, markdown/shiki,
 *   images) is pinned via ResizeObserver while following.
 * - `snapshot`: structural counts → "N pembaruan baru" while detached.
 * - `resetKey`: session id; a change re-pins instantly with no pill.
 */
export function useScrollFollow({
  resetKey,
  snapshot,
  pinKey,
}: {
  resetKey: string;
  snapshot: UpdateSnapshot;
  /** Any value that changes when content may have grown (belt to RO's braces). */
  pinKey: unknown;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLElement | null>(null);

  const followingRef = useRef(true);
  const countRef = useRef(0);
  const baselineRef = useRef(snapshot);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const prevTopRef = useRef(0);
  const programmaticRef = useRef(false);
  const smoothUntilRef = useRef(0);
  const touchingRef = useRef(false);
  const userInputAtRef = useRef(0);

  const [pill, setPill] = useState<FollowPill>(HIDDEN);
  const pillRef = useRef<FollowPill>(HIDDEN);

  const getViewport = useCallback((): HTMLElement | null => {
    if (viewportRef.current?.isConnected) return viewportRef.current;
    viewportRef.current =
      containerRef.current?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]") ?? null;
    return viewportRef.current;
  }, []);

  const syncPill = useCallback(() => {
    const el = viewportRef.current;
    let next: FollowPill = HIDDEN;
    if (!followingRef.current) {
      const count = countRef.current;
      // No new updates: offer "Ke pesan terbaru" only once a full screen away.
      const far = !!el && distanceFromBottom(el) > el.clientHeight;
      if (count > 0 || far) next = { visible: true, count };
    }
    const prev = pillRef.current;
    if (prev.visible === next.visible && prev.count === next.count) return;
    pillRef.current = next;
    setPill(next);
  }, []);

  /** Mark the next scroll event(s) as ours: cleared two frames later, after
   *  the browser has dispatched the scroll event our write caused. */
  const markProgrammatic = useCallback(() => {
    programmaticRef.current = true;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        programmaticRef.current = false;
      })
    );
  }, []);

  const pin = useCallback(() => {
    const el = getViewport();
    if (!el || !followingRef.current) return;
    // Finger on the glass: never fight a drag that may be heading up (its
    // scroll event may not have been dispatched yet). touchend re-pins via
    // the next token / resize while still following.
    if (touchingRef.current) return;
    if (Date.now() < smoothUntilRef.current) {
      // A smooth jump is in flight: retarget it instead of snapping.
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      return;
    }
    if (distanceFromBottom(el) < 1) return;
    markProgrammatic();
    el.scrollTop = el.scrollHeight;
    prevTopRef.current = el.scrollTop;
  }, [getViewport, markProgrammatic]);

  const resume = useCallback(() => {
    followingRef.current = true;
    countRef.current = 0;
    baselineRef.current = snapshotRef.current;
    syncPill();
  }, [syncPill]);

  /** Pill tap (smooth) or own send (instant): back to the bottom, follow on. */
  const jumpToBottom = useCallback(
    (behavior: "smooth" | "instant" = "smooth") => {
      resume();
      const el = getViewport();
      if (!el) return;
      if (behavior === "smooth") {
        smoothUntilRef.current = Date.now() + SMOOTH_TIMEOUT_MS;
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        smoothUntilRef.current = 0;
        markProgrammatic();
        el.scrollTop = el.scrollHeight;
        prevTopRef.current = el.scrollTop;
      }
    },
    [getViewport, markProgrammatic, resume]
  );

  // Scroll + user-intent listeners (all passive: momentum stays native).
  useEffect(() => {
    const el = getViewport();
    if (!el) return;
    prevTopRef.current = el.scrollTop;

    const markInput = () => {
      userInputAtRef.current = Date.now();
      smoothUntilRef.current = 0; // the user grabbed it: cancel our smooth jump
    };
    const onTouchStart = () => {
      touchingRef.current = true;
      markInput();
    };
    const onTouchEnd = () => {
      touchingRef.current = false;
      userInputAtRef.current = Date.now();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) markInput();
    };
    const onScroll = () => {
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      // Clamp: iOS rubber-band past the bottom bouncing back is not "up".
      const top = Math.min(el.scrollTop, maxTop);
      const distance = distanceFromBottom(el);
      const smoothing = Date.now() < smoothUntilRef.current;
      if (smoothing && distance < 2) smoothUntilRef.current = 0;
      const verdict = classifyScroll({
        programmatic: programmaticRef.current || smoothing,
        userInput: touchingRef.current || Date.now() - userInputAtRef.current < USER_INPUT_WINDOW_MS,
        prevTop: prevTopRef.current,
        top,
        distance,
      });
      prevTopRef.current = top;
      if (verdict === "detach" && followingRef.current) {
        followingRef.current = false;
        countRef.current = 0;
        baselineRef.current = snapshotRef.current;
      } else if (verdict === "follow" && !followingRef.current) {
        resume();
        return;
      }
      if (!followingRef.current) syncPill();
    };

    const passive = { passive: true } as const;
    el.addEventListener("scroll", onScroll, passive);
    el.addEventListener("touchstart", onTouchStart, passive);
    el.addEventListener("touchmove", markInput, passive);
    el.addEventListener("touchend", onTouchEnd, passive);
    el.addEventListener("touchcancel", onTouchEnd, passive);
    el.addEventListener("wheel", markInput, passive);
    el.addEventListener("pointerdown", markInput, passive); // scrollbar drag
    el.addEventListener("keydown", onKeyDown, passive);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", markInput);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", markInput);
      el.removeEventListener("pointerdown", markInput);
      el.removeEventListener("keydown", onKeyDown);
    };
  }, [getViewport, resume, syncPill]);

  // Content growth that no React dep sees (shiki, images, card expand), and
  // the viewport shrinking (mobile keyboard opening under the composer).
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) pin();
      else syncPill();
    });
    observer.observe(content);
    const viewport = getViewport();
    if (viewport) observer.observe(viewport);
    return () => observer.disconnect();
  }, [getViewport, pin, syncPill]);

  // Session open / switch: straight to the bottom, instant, no pill.
  useEffect(() => {
    smoothUntilRef.current = 0;
    jumpToBottom("instant");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on session change
  }, [resetKey]);

  // Structural updates: count while detached, absorb while following.
  const snapKey = JSON.stringify(snapshot);
  useEffect(() => {
    const next = snapshotRef.current;
    if (sameSnapshot(baselineRef.current, next)) return;
    if (!followingRef.current) countRef.current += countNewUpdates(baselineRef.current, next);
    baselineRef.current = next;
    syncPill();
  }, [snapKey, syncPill]);

  // Tokens / steps / cards: pin only while following — never when detached.
  useEffect(() => {
    pin();
  }, [pinKey, snapKey, pin]);

  return { containerRef, contentRef, pill, jumpToBottom };
}
