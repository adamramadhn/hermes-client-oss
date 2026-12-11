/**
 * Homescreen hero sky — pixel props in the mascot's style: 20 rows × 20 chars,
 * letters resolved through the mascot's global PAL (fixed colours, so a user
 * palette never recolours the sky). Rendered as a STATIC SVG (no canvas, no
 * rAF): the hero keeps exactly one animated canvas — the cat.
 */
import { PAL } from "@/lib/mascot/data";

export type DayPeriod = "pagi" | "siang" | "sore" | "malam";
export type SkyGrid = readonly string[];

/* MATAHARI: piringan Y, sorot W kiri-atas, bayangan B kanan-bawah, 8 sinar. */
export const SUN: SkyGrid = [
"....................",
".........YY.........",
".........YY.........",
"...Y............Y...",
"....Y..........Y....",
".......YYYYYY.......",
"......YYYYYYYY......",
".....YYWWYYYYYY.....",
".....YYWYYYYYYY.....",
".YY..YYYYYYYYYB..YY.",
".YY..YYYYYYYYYB..YY.",
".....YYYYYYYYYB.....",
".....YYYYYYYYBB.....",
"......YYYYYYBB......",
".......YYBBBB.......",
"....Y..........Y....",
"...Y............Y...",
".........YY.........",
".........YY.........",
"....................",
];

/* BULAN: sabit krem W bertepi perak L + dua bintang plus (Y) dan satu titik. */
export const MOON: SkyGrid = [
"....................",
"....................",
"....................",
"................Y...",
"........L......YYY..",
"......LW........Y...",
".....LW.............",
"....LWW.............",
"....WWW.............",
"...LWWW.............",
"...LWWW.............",
"...LWWWW............",
"....WWWWW...........",
"....LWWWWW........W.",
".....LWWWWWWWL......",
"......LWWWWWL.......",
"........LLL.........",
"..............Y.....",
"....................",
"....................",
];

/* BINTANG: tiga bintang plus (Y) + titik (W), untuk langit malam. */
export const STARS: SkyGrid = [
"....................",
"..W.................",
"..........Y.........",
".........YYY....W...",
"..........Y.........",
"....................",
"...Y................",
"..YYY.........W.....",
"...Y................",
"....................",
"...........W........",
"....................",
"......W.........Y...",
"...............YYY..",
"................Y...",
"....................",
"..W.................",
"..........W.........",
"....................",
"....................",
];

/* AWAN: krem W, dasar perak L — langit pagi/siang. */
export const CLOUD: SkyGrid = [
"....................",
"....................",
"....................",
"....................",
"....................",
"....................",
"........WWWW........",
".......WWWWWW.......",
"....WWWWWWWWWW......",
"...WWWWWWWWWWWWW....",
"..WWWWWWWWWWWWWWW...",
"..WWWWWWWWWWWWWWWW..",
"...LLLLLLLLLLLLLL...",
"....................",
"....................",
"....................",
"....................",
"....................",
"....................",
"....................",
];

/** Per-period letter overrides (sore = sun sinking orange). */
const RECOLOR: Partial<Record<DayPeriod, Record<string, string>>> = {
  sore: { Y: PAL.B, B: PAL.D, W: PAL.Y },
};

export function skyColors(period: DayPeriod): Record<string, string> {
  return { ...PAL, ...(RECOLOR[period] ?? {}) };
}

/** Which props a period shows (the sky "scene"). */
export function skyScene(period: DayPeriod): { body: "sun" | "moon"; stars: boolean; cloud: boolean } {
  if (period === "malam") return { body: "moon", stars: true, cloud: false };
  return { body: "sun", stars: false, cloud: period !== "sore" };
}

/** Run-merging lives with the engine (shared by sky + pixel icons). */
export { gridRuns, type PixelRun } from "@/lib/mascot/engine";
