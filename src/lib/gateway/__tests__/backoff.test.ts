import { describe, expect, it } from "vitest";
import { backoffDelay } from "@/lib/gateway/manager";

describe("backoffDelay", () => {
  it("doubles from 1s and caps at 15s", () => {
    const mid = () => 0.5; // no jitter
    expect([0, 1, 2, 3, 4, 10].map((a) => backoffDelay(a, mid))).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
  });
  it("jitters within ±20%", () => {
    expect(backoffDelay(0, () => 0)).toBe(800);
    expect(backoffDelay(10, () => 0.999999)).toBeLessThanOrEqual(18000);
  });
});
