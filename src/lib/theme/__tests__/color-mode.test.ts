import { describe, expect, it } from "vitest";

import {
  COLOR_MODE_KEY,
  COLOR_MODE_SCRIPT,
  THEME_COLOR,
  parseColorMode,
  resolveColorMode,
} from "@/lib/theme/color-mode";

describe("mode tampilan persist", () => {
  it("defaults to Gelap for missing/garbage values (zero-diff for existing users)", () => {
    expect(parseColorMode(null)).toBe("dark");
    expect(parseColorMode(undefined)).toBe("dark");
    expect(parseColorMode("Light")).toBe("dark");
    expect(parseColorMode("on")).toBe("dark");
  });
  it("accepts the three explicit prefs", () => {
    expect(parseColorMode("light")).toBe("light");
    expect(parseColorMode("dark")).toBe("dark");
    expect(parseColorMode("system")).toBe("system");
  });
  it("uses the app's hermes: key prefix", () => {
    expect(COLOR_MODE_KEY).toBe("hermes:color-mode");
  });
  it("resolves Sistem from the OS preference", () => {
    expect(resolveColorMode("system", true)).toBe("dark");
    expect(resolveColorMode("system", false)).toBe("light");
    expect(resolveColorMode("light", true)).toBe("light");
    expect(resolveColorMode("dark", false)).toBe("dark");
  });

  it("head script switches to light only when asked, and never throws", () => {
    const run = (stored: string | null, { systemDark = true, throws = false } = {}) => {
      const attrs: Record<string, string> = {};
      const classes = new Set(["dark"]);
      let theme = THEME_COLOR.dark;
      const localStorage = {
        getItem: (key: string) => {
          if (throws) throw new Error("blocked");
          return key === COLOR_MODE_KEY ? stored : null;
        },
      };
      const document = {
        documentElement: {
          setAttribute: (k: string, v: string) => (attrs[k] = v),
          classList: { remove: (c: string) => classes.delete(c) },
        },
        querySelector: () => ({ setAttribute: (_k: string, v: string) => (theme = v) }),
      };
      const window = { matchMedia: () => ({ matches: systemDark }) };
      new Function("localStorage", "document", "window", COLOR_MODE_SCRIPT)(localStorage, document, window);
      return { attrs, dark: classes.has("dark"), theme };
    };
    expect(run(null)).toEqual({ attrs: {}, dark: true, theme: THEME_COLOR.dark });
    expect(run("dark")).toEqual({ attrs: {}, dark: true, theme: THEME_COLOR.dark });
    expect(run("light")).toEqual({ attrs: { "data-mode": "light" }, dark: false, theme: THEME_COLOR.light });
    expect(run("system", { systemDark: true }).dark).toBe(true);
    expect(run("system", { systemDark: false }).attrs).toEqual({ "data-mode": "light" });
    expect(run("light", { throws: true })).toEqual({ attrs: {}, dark: true, theme: THEME_COLOR.dark });
  });
});
