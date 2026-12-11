import { describe, expect, it } from "vitest";

import {
  EMPTY_SNAPSHOT,
  FOLLOW_THRESHOLD_PX,
  classifyScroll,
  countNewUpdates,
  distanceFromBottom,
  isNearBottom,
  sameSnapshot,
  updatesLabel,
} from "@/lib/chat/scroll-follow";

describe("distance / near bottom", () => {
  it("measures px left below the viewport", () => {
    expect(distanceFromBottom({ scrollHeight: 2000, scrollTop: 1200, clientHeight: 700 })).toBe(100);
    expect(distanceFromBottom({ scrollHeight: 500, scrollTop: 0, clientHeight: 700 })).toBe(0);
  });
  it("uses the threshold inclusively", () => {
    expect(isNearBottom(FOLLOW_THRESHOLD_PX)).toBe(true);
    expect(isNearBottom(FOLLOW_THRESHOLD_PX + 1)).toBe(false);
  });
});

describe("classifyScroll", () => {
  const base = { programmatic: false, userInput: true, prevTop: 1000, top: 1000, distance: 0 };
  it("ignores our own programmatic scrolls", () => {
    expect(classifyScroll({ ...base, programmatic: true, userInput: false, top: 200, distance: 900 })).toBe("keep");
    expect(classifyScroll({ ...base, programmatic: true, prevTop: 500, top: 900, distance: 600 })).toBe("keep");
  });
  it("a user drag up still detaches while a pin is in flight (fast streaming)", () => {
    expect(classifyScroll({ ...base, programmatic: true, top: 980, distance: 20 })).toBe("detach");
  });
  it("detaches on a user scroll up, even inside the threshold", () => {
    expect(classifyScroll({ ...base, top: 970, distance: 30 })).toBe("detach");
    expect(classifyScroll({ ...base, top: 300, distance: 700 })).toBe("detach");
  });
  it("does not detach when the upward jump is not user-driven (content shrank)", () => {
    expect(classifyScroll({ ...base, userInput: false, top: 900, distance: 400 })).toBe("keep");
  });
  it("re-follows when scrolling down into the bottom zone", () => {
    expect(classifyScroll({ ...base, prevTop: 800, top: 950, distance: 50 })).toBe("follow");
    expect(classifyScroll({ ...base, userInput: false, prevTop: 800, top: 950, distance: 50 })).toBe("follow");
  });
  it("stays put scrolling down but still far from the bottom", () => {
    expect(classifyScroll({ ...base, prevTop: 100, top: 300, distance: 900 })).toBe("keep");
  });
});

describe("countNewUpdates", () => {
  it("counts events, not tokens", () => {
    const a = { ...EMPTY_SNAPSHOT, messages: 4 };
    expect(countNewUpdates(a, a)).toBe(0); // token delta: nothing structural changed
    expect(countNewUpdates(a, { ...a, turn: 1 })).toBe(1); // turn started
    expect(countNewUpdates({ ...a, turn: 1 }, { ...a, turn: 1, steps: 2 })).toBe(2); // two tool steps done
    expect(countNewUpdates(a, { ...a, approvals: 1, clarifies: 1, queued: 1 })).toBe(3);
  });
  it("counts the settled message but not the turn ending", () => {
    const live = { ...EMPTY_SNAPSHOT, messages: 4, turn: 1, steps: 3 };
    expect(countNewUpdates(live, { ...EMPTY_SNAPSHOT, messages: 5 })).toBe(1);
  });
  it("sameSnapshot compares every part", () => {
    expect(sameSnapshot(EMPTY_SNAPSHOT, { ...EMPTY_SNAPSHOT })).toBe(true);
    expect(sameSnapshot(EMPTY_SNAPSHOT, { ...EMPTY_SNAPSHOT, queued: 1 })).toBe(false);
  });
});

describe("updatesLabel", () => {
  it("formats Indonesian copy with a 9+ cap", () => {
    expect(updatesLabel(1)).toBe("1 pembaruan baru");
    expect(updatesLabel(2)).toBe("2 pembaruan baru");
    expect(updatesLabel(9)).toBe("9 pembaruan baru");
    expect(updatesLabel(10)).toBe("9+ pembaruan baru");
    expect(updatesLabel(0)).toBe("Ke pesan terbaru");
  });
});
