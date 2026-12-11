/**
 * Mode tampilan (Terang / Gelap / Sistem). ONE attribute on <html>:
 * data-mode="light" (and the `.dark` class removed) switches every token in
 * globals.css to the light set. Gelap = the original palette = no attribute,
 * so a device that never picked a mode renders exactly as before.
 * Persisted per device in localStorage (`hermes:` prefix like other prefs).
 */
export type ColorModePref = "light" | "dark" | "system";
export type ResolvedColorMode = "light" | "dark";

export const COLOR_MODE_KEY = "hermes:color-mode";
/** Same-tab change signal (`storage` only fires in OTHER tabs). */
export const COLOR_MODE_EVENT = "hermes:color-mode-changed";
export const COLOR_MODE_ATTR = "data-mode";
export const COLOR_MODE_DEFAULT: ColorModePref = "dark";
export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Browser chrome colour (meta theme-color) = the canvas of each mode. */
export const THEME_COLOR: Record<ResolvedColorMode, string> = {
  dark: "#0A0A0B",
  light: "#F8F0E1",
};

/** Missing/garbage → Gelap (status quo). */
export function parseColorMode(raw: string | null | undefined): ColorModePref {
  return raw === "light" || raw === "system" || raw === "dark" ? raw : COLOR_MODE_DEFAULT;
}

export function resolveColorMode(pref: ColorModePref, systemDark: boolean): ResolvedColorMode {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref;
}

/**
 * Inline <head> script: applies the mode BEFORE first paint, so a light-mode
 * user never sees a dark flash on load. Storage blocked → stays dark.
 * <html> carries suppressHydrationWarning, so the pre-hydration class and
 * attribute change is safe. Mirrors applyColorMode() in the client module.
 */
export const COLOR_MODE_SCRIPT = `(function(){try{var p=localStorage.getItem(${JSON.stringify(
  COLOR_MODE_KEY
)});var l=p==="light"||(p==="system"&&!(window.matchMedia&&window.matchMedia(${JSON.stringify(
  DARK_QUERY
)}).matches));if(!l)return;var r=document.documentElement;r.setAttribute(${JSON.stringify(
  COLOR_MODE_ATTR
)},"light");r.classList.remove("dark");var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",${JSON.stringify(
  THEME_COLOR.light
)})}catch(e){}})();`;
