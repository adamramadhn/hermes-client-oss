import { describe, expect, it } from "vitest";

import { gridRuns } from "@/lib/mascot/engine";
import { PIXEL_ICONS, type PixelIconName } from "@/lib/mascot/icons";
import {
  PIXEL_THEME_KEY,
  PIXEL_THEME_SCRIPT,
  parsePixelTheme,
  serializePixelTheme,
} from "@/lib/theme/pixel-theme";

describe("tema piksel persist", () => {
  it("defaults OFF; only an explicit 'on' enables", () => {
    expect(parsePixelTheme(null)).toBe(false);
    expect(parsePixelTheme(undefined)).toBe(false);
    expect(parsePixelTheme("off")).toBe(false);
    expect(parsePixelTheme("true")).toBe(false);
    expect(parsePixelTheme("on")).toBe(true);
  });
  it("round-trips", () => {
    for (const on of [true, false]) expect(parsePixelTheme(serializePixelTheme(on))).toBe(on);
  });
  it("uses the app's hermes: key prefix", () => {
    expect(PIXEL_THEME_KEY).toBe("hermes:pixel-theme");
  });
  it("head script sets the attribute only for 'on' and never throws", () => {
    const run = (stored: string | null, throws = false) => {
      const attrs: Record<string, string> = {};
      const localStorage = {
        getItem: (key: string) => {
          if (throws) throw new Error("blocked");
          return key === PIXEL_THEME_KEY ? stored : null;
        },
      };
      const document = { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
      new Function("localStorage", "document", PIXEL_THEME_SCRIPT)(localStorage, document);
      return attrs;
    };
    expect(run("on")).toEqual({ "data-theme": "pixel" });
    expect(run("off")).toEqual({});
    expect(run(null)).toEqual({});
    expect(run("on", true)).toEqual({});
  });
});

describe("ikon piksel", () => {
  const names = Object.keys(PIXEL_ICONS) as PixelIconName[];
  it("maps every icon used on the beranda", () => {
    expect(names.sort()).toEqual(["alert", "close", "more", "panel", "pencil", "pin", "plus", "search", "settings", "star", "trash"]);
  });
  it("every icon is 16×16, uses only ink letters, and is not empty", () => {
    for (const name of names) {
      const rows = PIXEL_ICONS[name];
      expect(rows, name).toHaveLength(16);
      for (const row of rows) {
        expect(row, name).toHaveLength(16);
        expect(row, name).toMatch(/^[.#+]+$/);
      }
      expect(gridRuns(rows).length, name).toBeGreaterThan(0);
    }
  });
  it("symmetric glyphs are mirror-symmetric", () => {
    for (const name of ["close", "plus", "more", "trash", "alert", "settings", "pin", "star"] as const) {
      for (const row of PIXEL_ICONS[name]) expect(row, name).toBe([...row].reverse().join(""));
    }
  });
});
