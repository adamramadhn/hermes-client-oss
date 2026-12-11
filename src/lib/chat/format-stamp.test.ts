import { describe, expect, it } from "vitest";

import { formatStamp, stampIso } from "./format-stamp";

const now = new Date(2026, 10, 29, 15, 30).getTime(); // 29 Nov 2026 15:30 local
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo, d, h, mi).getTime();

describe("formatStamp", () => {
  it("today → HH:MM (zero-padded, 24h)", () => {
    expect(formatStamp(at(2026, 10, 29, 9, 5), now)).toBe("09:05");
    expect(formatStamp(at(2026, 10, 29, 0, 0), now)).toBe("00:00");
    expect(formatStamp(at(2026, 10, 29, 15, 29), now)).toBe("15:29");
  });

  it("yesterday → Kemarin HH:MM (calendar day, not 24h window)", () => {
    expect(formatStamp(at(2026, 10, 28, 23, 59), now)).toBe("Kemarin 23:59");
    expect(formatStamp(at(2026, 10, 28, 0, 1), now)).toBe("Kemarin 00:01");
  });

  it("older in the same year → DD/MM HH:MM", () => {
    expect(formatStamp(at(2026, 10, 27, 14, 5), now)).toBe("27/11 14:05");
    expect(formatStamp(at(2026, 0, 3, 8, 0), now)).toBe("03/01 08:00");
  });

  it("another year → DD/MM/YY HH:MM", () => {
    expect(formatStamp(at(2025, 11, 31, 22, 10), now)).toBe("31/12/25 22:10");
  });

  it("crosses a month boundary for Kemarin", () => {
    expect(formatStamp(at(2026, 10, 30, 23, 0), at(2026, 11, 1, 1, 0))).toBe("Kemarin 23:00");
  });

  it("future (clock skew) counts as today", () => {
    expect(formatStamp(at(2026, 10, 29, 16, 0), now)).toBe("16:00");
  });

  it("missing/invalid → empty string (caller omits)", () => {
    expect(formatStamp(undefined, now)).toBe("");
    expect(formatStamp(null, now)).toBe("");
    expect(formatStamp(0, now)).toBe("");
    expect(formatStamp(Number.NaN, now)).toBe("");
    expect(formatStamp(Number.POSITIVE_INFINITY, now)).toBe("");
    expect(formatStamp(9e15, now)).toBe("");
  });
});

describe("stampIso", () => {
  it("ISO for valid, undefined for invalid", () => {
    expect(stampIso(Date.UTC(2026, 10, 29, 8, 0))).toBe("2026-11-29T08:00:00.000Z");
    expect(stampIso(undefined)).toBeUndefined();
    expect(stampIso(9e15)).toBeUndefined();
  });
});
