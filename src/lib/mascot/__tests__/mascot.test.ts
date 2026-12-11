import { describe, expect, it } from "vitest";

import { DEFAULT_PALETTES, POSES } from "@/lib/mascot/data";
import {
  POSE_FOR_STATE,
  frameFor,
  letterMap,
  overlay,
  parse,
  parsePalettes,
  serializePalettes,
  shift,
  defaultPalettes,
} from "@/lib/mascot/engine";
import {
  MASCOT_PRIORITY,
  SLEEP_AFTER_MS,
  SUKSES_MS,
  nextTransitionIn,
  resolveMascotState,
  type MascotInputs,
} from "@/lib/mascot/state";

const NOW = 1_000_000;
const base: MascotInputs = { working: false, toolRunning: false, asking: false, outcome: null, lastActivityAt: NOW };

describe("resolveMascotState priority", () => {
  it("is duduk by default", () => {
    expect(resolveMascotState(base, NOW)).toBe("duduk");
  });
  it("error beats everything and holds indefinitely", () => {
    const s = { ...base, working: true, toolRunning: true, asking: true, outcome: { kind: "error" as const, at: NOW } };
    expect(resolveMascotState(s, NOW)).toBe("error");
    expect(resolveMascotState(s, NOW + 60 * 60_000)).toBe("error");
  });
  it("sukses beats working, then expires after one loop", () => {
    const s = { ...base, working: true, outcome: { kind: "complete" as const, at: NOW } };
    expect(resolveMascotState(s, NOW + 100)).toBe("sukses");
    expect(resolveMascotState({ ...s, working: false }, NOW + SUKSES_MS)).toBe("duduk");
  });
  it("kerja when a tool runs inside a working turn, else pikir", () => {
    expect(resolveMascotState({ ...base, working: true }, NOW)).toBe("pikir");
    expect(resolveMascotState({ ...base, working: true, toolRunning: true }, NOW)).toBe("kerja");
  });
  it("toolRunning alone (no working turn) does not show kerja", () => {
    expect(resolveMascotState({ ...base, toolRunning: true }, NOW)).toBe("duduk");
  });
  it("pikir beats tanya; tanya beats idle/tidur", () => {
    expect(resolveMascotState({ ...base, working: true, asking: true }, NOW)).toBe("pikir");
    expect(resolveMascotState({ ...base, asking: true }, NOW + SLEEP_AFTER_MS * 2)).toBe("tanya");
  });
  it("falls asleep only after SLEEP_AFTER_MS of inactivity", () => {
    expect(resolveMascotState(base, NOW + SLEEP_AFTER_MS - 1)).toBe("duduk");
    expect(resolveMascotState(base, NOW + SLEEP_AFTER_MS)).toBe("tidur");
  });
  it("declares the documented order", () => {
    expect(MASCOT_PRIORITY).toEqual(["error", "sukses", "kerja", "pikir", "tanya", "tidur", "duduk"]);
  });
});

describe("nextTransitionIn", () => {
  it("schedules sukses expiry and sleep; nothing for input-driven states", () => {
    expect(nextTransitionIn({ ...base, outcome: { kind: "complete", at: NOW } }, NOW + 500)).toBe(SUKSES_MS - 500);
    expect(nextTransitionIn(base, NOW + 1000)).toBe(SLEEP_AFTER_MS - 1000);
    expect(nextTransitionIn({ ...base, working: true }, NOW)).toBeNull();
    expect(nextTransitionIn({ ...base, outcome: { kind: "error", at: NOW } }, NOW)).toBeNull();
  });
});

describe("engine (demo parity)", () => {
  it("every pose is 20×20 and maps from every state", () => {
    for (const rows of Object.values(POSES)) {
      expect(rows).toHaveLength(20);
      for (const r of rows) expect(r).toHaveLength(20);
    }
    for (const state of Object.keys(POSE_FOR_STATE) as (keyof typeof POSE_FOR_STATE)[]) {
      for (let f = 0; f < 30; f++) {
        const g = frameFor(POSE_FOR_STATE[state], f);
        expect(g).toHaveLength(20);
        expect(g.every((row) => row.length === 20)).toBe(true);
      }
    }
  });
  it("overlay takes row-strings and skips '.'; shift drops off-grid cells", () => {
    const g = parse(Array(20).fill(""));
    const o = overlay(g, ["A.B"], 18, 0);
    expect(o[0].slice(18)).toEqual(["A", "."]);
    expect(shift(o, 1, 0)[0][19]).toBe("A");
  });
  it("frame 0 of idle equals the raw pose (reduced-motion frame)", () => {
    expect(frameFor("idle", 0)).toEqual(parse(POSES.idle));
  });
  it("every letter used in any frame resolves to a colour", () => {
    for (const kind of ["tabi", "abu", "tux"] as const) {
      const lmap = letterMap(DEFAULT_PALETTES[kind]);
      const used = new Set<string>();
      for (const state of Object.values(POSE_FOR_STATE))
        for (let f = 0; f < 30; f++) for (const row of frameFor(state, f)) for (const c of row) used.add(c);
      used.delete(".");
      expect([...used].filter((c) => !lmap[c])).toEqual([]);
    }
  });
});

describe("maskot-palette-v1 format", () => {
  it("defaults on missing/garbage; accepts per-kind named-role hex only", () => {
    expect(parsePalettes(null)).toEqual(defaultPalettes());
    expect(parsePalettes("{nope")).toEqual(defaultPalettes());
    const p = parsePalettes(JSON.stringify({ tabi: { body: "#00FF00", eye: "red", bogus: "#123456" } }));
    expect(p.tabi.body).toBe("#00ff00");
    expect(p.tabi.eye).toBe(DEFAULT_PALETTES.tabi.eye);
    expect(p.abu).toEqual(DEFAULT_PALETTES.abu);
  });
  it("serializes null when all default, else the full per-kind map that round-trips", () => {
    expect(serializePalettes(defaultPalettes())).toBeNull();
    const set = defaultPalettes();
    set.tux.outline = "#abcdef";
    const raw = serializePalettes(set);
    expect(raw).not.toBeNull();
    expect(Object.keys(JSON.parse(raw as string))).toEqual(["tabi", "abu", "tux"]);
    expect(parsePalettes(raw)).toEqual(set);
  });
});
