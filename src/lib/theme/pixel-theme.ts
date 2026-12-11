/**
 * Pixel theme ("Tema piksel") — ONE attribute on <html>: data-theme="pixel".
 * Every pixel style lives in globals.css scoped to that attribute; turning
 * the theme on/off never re-renders components. Persisted per device in
 * localStorage (`hermes:` prefix like the other app prefs), default OFF.
 */
export const PIXEL_THEME_KEY = "hermes:pixel-theme";
/** Same-tab change signal (`storage` only fires in OTHER tabs). */
export const PIXEL_THEME_EVENT = "hermes:pixel-theme-changed";
export const PIXEL_THEME_ATTR = "data-theme";
export const PIXEL_THEME_VALUE = "pixel";

/** Only an explicit "on" enables it — missing/garbage stays OFF. */
export function parsePixelTheme(raw: string | null | undefined): boolean {
  return raw === "on";
}

export function serializePixelTheme(on: boolean): "on" | "off" {
  return on ? "on" : "off";
}

/**
 * Inline <head> script: applies the attribute BEFORE first paint (no flash
 * of the plain theme on reload). Storage blocked → stays off. <html> already
 * carries suppressHydrationWarning, so the pre-hydration attribute is safe.
 */
export const PIXEL_THEME_SCRIPT = `(function(){try{if(localStorage.getItem(${JSON.stringify(
  PIXEL_THEME_KEY
)})==="on")document.documentElement.setAttribute(${JSON.stringify(PIXEL_THEME_ATTR)},${JSON.stringify(
  PIXEL_THEME_VALUE
)})}catch(e){}})();`;
