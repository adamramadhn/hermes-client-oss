/**
 * Pixel-cat mascot ENGINE — pure port of the demo's grid logic
 * (the owner's own project demo: parse/clone/shift/overlay/frameFor/letterMap
 * + the `maskot-palette-v1` storage format). No DOM here: rendering lives in
 * components/mascot/mascot-cat.tsx. Logic is ported as-is; only types added.
 */
import {
  DEFAULT_PALETTES,
  PAL,
  POSES,
  QSHAPE,
  ROLE_LETTER,
  SPARK,
  SWEAT,
  PAW_UP,
  WAVE_FAR,
  WAVE_NEAR,
  ZBIG,
  ZSMALL,
  type MascotVariant,
  type Palette,
  type PaletteRole,
  type PoseKey,
} from "@/lib/mascot/data";

export type Grid = string[][];

/**
 * Mascot state names used by the PWA (demo key `idle` = `duduk`).
 * sapa/dengar/bicara are presentational (empty-session greeting, hands-free
 * voice loop) — the chat resolver in lib/mascot/state never returns them.
 */
export type MascotState =
  | "duduk"
  | "pikir"
  | "tanya"
  | "kerja"
  | "sukses"
  | "error"
  | "tidur"
  | "sapa"
  | "dengar"
  | "bicara";

export const POSE_FOR_STATE: Record<MascotState, PoseKey> = {
  duduk: "idle",
  pikir: "pikir",
  tanya: "tanya",
  kerja: "kerja",
  sukses: "sukses",
  error: "error",
  tidur: "tidur",
  sapa: "sapa",
  dengar: "dengar",
  bicara: "bicara",
};

export const STATE_FPS: Record<PoseKey, number> = { idle: 7, pikir: 5, tanya: 6, kerja: 10, sukses: 9, error: 10, tidur: 4, sapa: 6, dengar: 6, bicara: 8 };

/** Demo auto-returns `sukses` to idle after one loop (1400ms in its tick). */
export const SUKSES_LOOP_MS = 1400;

export function qmark(color: string): string[] {
  return QSHAPE.map((r) => r.split("").map((c) => (c === "K" ? color : c)).join(""));
}

export function parse(rows: readonly string[]): Grid {
  return rows.map((r) => r.padEnd(20, ".").slice(0, 20).split(""));
}

export function clone(g: Grid): Grid {
  return g.map((r) => r.slice());
}

export function shift(g: Grid, dx: number, dy: number): Grid {
  const out: Grid = Array.from({ length: 20 }, () => Array(20).fill("."));
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 20; x++) {
      const nx = x + dx,
        ny = y + dy;
      if (nx >= 0 && nx < 20 && ny >= 0 && ny < 20) out[ny][nx] = g[y][x];
    }
  return out;
}

/** `patch` MUST be an array of row-strings (each row is split into cells). */
export function overlay(g: Grid, patch: readonly string[], ox: number, oy: number): Grid {
  const out = clone(g);
  patch.forEach((row, j) =>
    row.split("").forEach((c, i) => {
      const x = ox + i,
        y = oy + j;
      if (x >= 0 && x < 20 && y >= 0 && y < 20 && c !== ".") out[y][x] = c;
    })
  );
  return out;
}

/** Pose + micro-animation for frame `f` (letters; colours resolved at draw). */
export function frameFor(state: PoseKey, f: number): Grid {
  let g = parse(POSES[state]);
  const half = Math.floor(f / 2) % 2;
  switch (state) {
    case "idle": {
      if (f % 14 >= 12) {
        g = overlay(g, ["BB", "KK"], 4, 8);
        g = overlay(g, ["BB", "KK"], 12, 8);
      }
      if (half) g = overlay(g, ["KBBK"], 15, 12);
      break;
    }
    case "pikir": {
      const ph = f % 4;
      if (ph <= 2) g = overlay(g, ["W"], 10, 4);
      if (ph >= 1) g = overlay(g, ["WW", "WW"], 7, 2);
      if (ph >= 2) g = overlay(g, [".W.", "WWW", ".W."], 10, 0);
      if (f % 14 >= 12) {
        g = overlay(g, ["BB", "KK"], 4, 7);
        g = overlay(g, ["BB", "KK"], 12, 7);
      }
      break;
    }
    case "tanya": {
      g = overlay(g, qmark(half ? "Y" : "W"), 17, half ? 1 : 0);
      if (f % 14 >= 12) {
        g = overlay(g, ["BB", "KK"], 4, 7);
        g = overlay(g, ["BB", "KK"], 12, 7);
      }
      break;
    }
    case "kerja": {
      if (half) g = overlay(g, ["WW", "BB"], 5, 11);
      else g = overlay(g, ["WW", "BB"], 11, 11);
      g = overlay(g, half ? ["YY", "YY"] : ["WW", "WW"], 8, 14);
      break;
    }
    case "sukses": {
      const seq = [0, 0, -1, -1, 0, 0][f % 6];
      if (seq) g = shift(g, 0, seq);
      if (half) {
        const y = 8 + seq;
        g = overlay(g, ["BKB", "KBK"], 3, y);
        g = overlay(g, ["BKB", "KBK"], 12, y);
      }
      g = overlay(g, SPARK[f % 2], 0, 0);
      g = overlay(g, SPARK[(f + 1) % 2], 16, 1);
      break;
    }
    case "error": {
      const dx = [0, -1, 0, 1][f % 4];
      if (dx) g = shift(g, dx, 0);
      g = overlay(g, [SWEAT[f % 4]], 8, 1);
      g = overlay(g, [SWEAT[(f + 2) % 4]], 3, 2);
      break;
    }
    case "tidur": {
      if (half) g = overlay(g, ZBIG, 14, 1);
      else g = overlay(g, ZSMALL, 15, 3);
      break;
    }
    /* PWA-derived. Frame 0 (reduced motion) = raw pose: paw already raised. */
    case "sapa": {
      const ph = f % 16;
      // ~1.3 s of beckoning (paw bobs up + "ha-lo" mouth), then a calm rest.
      if (ph < 8 && half) {
        g = overlay(g, PAW_UP, 15, 3);
        g = overlay(g, ["RR"], 8, 11);
      }
      if (ph >= 14) {
        g = overlay(g, ["BB", "KK"], 4, 8);
        g = overlay(g, ["BB", "KK"], 12, 8);
      }
      break;
    }
    case "dengar": {
      const ph = f % 3; // sound ticks radiate: none → near → near+far
      if (ph >= 1) g = overlay(g, WAVE_NEAR, 17, 5);
      if (ph === 2) g = overlay(g, WAVE_FAR, 19, 4);
      if (f % 14 >= 12) {
        g = overlay(g, ["BB", "KK"], 4, 8);
        g = overlay(g, ["BB", "KK"], 12, 8);
      }
      break;
    }
    case "bicara": {
      // Uneven open/close reads as speech, not a metronome.
      if ([1, 0, 1, 1, 0, 0][f % 6]) g = overlay(g, ["RR"], 8, 11);
      if (half) g = overlay(g, ["KBBK"], 15, 12); // tail flick like idle
      break;
    }
  }
  return g;
}

/** Letter → hex for one palette (global props from PAL, roles overridden). */
export function letterMap(pal: Partial<Palette>): Record<string, string> {
  const m: Record<string, string> = { ...PAL };
  for (const r of Object.keys(ROLE_LETTER) as PaletteRole[]) if (pal[r]) m[ROLE_LETTER[r]] = pal[r] as string;
  return m;
}

/* ---------------- `maskot-palette-v1` (shared with the future custom page) ---------------- */

export const PALETTE_KEY = "maskot-palette-v1";
const HEX = /^#[0-9a-f]{6}$/i;
const VARIANTS: MascotVariant[] = ["tabi", "abu", "tux"];

export type PaletteSet = Record<MascotVariant, Palette>;

export function defaultPalettes(): PaletteSet {
  return {
    tabi: { ...DEFAULT_PALETTES.tabi },
    abu: { ...DEFAULT_PALETTES.abu },
    tux: { ...DEFAULT_PALETTES.tux },
  };
}

/** Parse a stored JSON string like the demo's loadPalettes(): per kind, per named role, hex only. */
export function parsePalettes(raw: string | null): PaletteSet {
  const out = defaultPalettes();
  let saved: unknown = null;
  try {
    saved = JSON.parse(raw || "null");
  } catch {
    saved = null;
  }
  if (!saved || typeof saved !== "object") return out;
  for (const kind of VARIANTS) {
    const s = (saved as Record<string, unknown>)[kind];
    if (!s || typeof s !== "object") continue;
    for (const r of Object.keys(ROLE_LETTER) as PaletteRole[]) {
      const v = (s as Record<string, unknown>)[r];
      if (typeof v === "string" && HEX.test(v)) out[kind][r] = v.toLowerCase();
    }
  }
  return out;
}

/** Serialize like the demo's savePalettes(): null (= remove the key) when all are defaults. */
export function serializePalettes(set: PaletteSet): string | null {
  const isDefault = (k: MascotVariant) =>
    (Object.keys(ROLE_LETTER) as PaletteRole[]).every(
      (r) => set[k][r].toLowerCase() === DEFAULT_PALETTES[k][r].toLowerCase()
    );
  if (VARIANTS.every(isDefault)) return null;
  return JSON.stringify({ tabi: { ...set.tabi }, abu: { ...set.abu }, tux: { ...set.tux } });
}

/* ---------------- Static vector rendering (sky props, pixel icons) ---------------- */

export interface PixelRun {
  x: number;
  y: number;
  w: number;
  c: string;
}

/** Merge each row into horizontal same-letter runs (fewer SVG rects); "." skipped. */
export function gridRuns(rows: readonly string[]): PixelRun[] {
  const runs: PixelRun[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let w = 1;
      while (x + w < row.length && row[x + w] === c) w++;
      if (c !== ".") runs.push({ x, y, w, c });
      x += w;
    }
  });
  return runs;
}
