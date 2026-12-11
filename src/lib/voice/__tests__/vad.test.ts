import { describe, expect, it } from "vitest";
import {
  CALIBRATION_MS,
  FLOOR_MAX,
  FLOOR_MIN,
  MAX_UTTERANCE_MS,
  SPEECH_END_MS,
  concat,
  decideTranscript,
  downsample,
  encodeWav,
  floorFrom,
  newVadState,
  rmsOf,
  trimTail,
  vadStep,
  type VadState,
} from "@/lib/voice/vad";

const listening = (floor = 0.01): VadState => ({ ...newVadState(0), floor });

describe("calibration", () => {
  it("collects until CALIBRATION_MS then sets a clamped floor", () => {
    const s = newVadState(0);
    expect(vadStep(s, "calibrating", 0.001, 30, 100)).toBe("none");
    expect(vadStep(s, "calibrating", 0.001, 30, CALIBRATION_MS)).toBe("calibrated");
    expect(s.floor).toBe(FLOOR_MIN);
  });
  it("floorFrom clamps both ends", () => {
    expect(floorFrom([])).toBe(FLOOR_MIN);
    expect(floorFrom([1, 1])).toBe(FLOOR_MAX);
    expect(floorFrom([0.02])).toBeCloseTo(0.02 * 1.3 + 0.004);
  });
});

describe("listening", () => {
  it("needs 250ms of continuous voice to start", () => {
    const s = listening();
    for (let t = 0; t < 7; t += 1) expect(vadStep(s, "listening", 0.5, 30, t * 30)).toBe("none");
    // a dip resets the run
    expect(vadStep(s, "listening", 0.0, 30, 210)).toBe("none");
    expect(s.aboveMs).toBe(0);
    let action = "none";
    for (let t = 0; t < 9 && action === "none"; t += 1) action = vadStep(s, "listening", 0.5, 30, 1000 + t * 30);
    expect(action).toBe("speech-start");
    expect(s.voicedMs).toBeGreaterThanOrEqual(250);
    expect(s.recordStart).toBe(1000 + 8 * 30);
  });
});

describe("recording", () => {
  it("ends after SPEECH_END_MS of silence, voice resets the silence run", () => {
    const s = { ...listening(), recordStart: 0 };
    expect(vadStep(s, "recording", 0.0, 500, 500)).toBe("none");
    expect(vadStep(s, "recording", 0.5, 30, 530)).toBe("none");
    expect(s.belowMs).toBe(0);
    expect(vadStep(s, "recording", 0.0, SPEECH_END_MS, 1500)).toBe("speech-end");
  });
  it("hard-caps the utterance length", () => {
    const s = { ...listening(), recordStart: 0 };
    expect(vadStep(s, "recording", 0.5, 30, MAX_UTTERANCE_MS)).toBe("speech-end");
  });
});

describe("pcm", () => {
  it("rms / concat", () => {
    expect(rmsOf(new Float32Array([]))).toBe(0);
    expect(rmsOf(new Float32Array([0.5, -0.5]))).toBeCloseTo(0.5);
    expect(Array.from(concat([new Float32Array([1]), new Float32Array([2, 3])]))).toEqual([1, 2, 3]);
  });
  it("trimTail keeps 400ms of trailing silence", () => {
    const samples = new Float32Array(1000); // 1s @ 1kHz
    expect(trimTail(samples, 900, 1000).length).toBe(500);
    expect(trimTail(samples, 300, 1000)).toBe(samples);
    expect(trimTail(samples, 5000, 1000)).toBe(samples); // never trims everything
  });
  it("downsample averages and passes through when not higher", () => {
    expect(Array.from(downsample(new Float32Array([1, 3, 5, 7]), 32_000, 16_000))).toEqual([2, 6]);
    const same = new Float32Array([1]);
    expect(downsample(same, 16_000)).toBe(same);
  });
  it("encodeWav writes a 44-byte header + 16-bit samples", async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1]), 16_000);
    expect(blob.size).toBe(44 + 6);
    const view = new DataView(await blob.arrayBuffer());
    expect(String.fromCharCode(...new Uint8Array(await blob.slice(0, 4).arrayBuffer()))).toBe("RIFF");
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getInt16(46, true)).toBe(0x7fff);
    expect(view.getInt16(48, true)).toBe(-0x8000);
  });
});

describe("decideTranscript", () => {
  it("sends trimmed text and resets streaks", () => {
    const k = { empty: 2, error: 2 };
    expect(decideTranscript({ ok: true, text: " halo " }, k)).toEqual({ type: "send", text: "halo" });
    expect(k).toEqual({ empty: 0, error: 0 });
  });
  it("stops after 3 empty transcripts", () => {
    const k = { empty: 0, error: 0 };
    expect(decideTranscript({ ok: true, text: "" }, k).type).toBe("listen");
    expect(decideTranscript({ ok: true, text: " " }, k).type).toBe("listen");
    expect(decideTranscript({ ok: true, text: "" }, k)).toMatchObject({ type: "stop" });
  });
  it("stops immediately when STT is unavailable", () => {
    const out = decideTranscript({ ok: false, message: "x", reason: "stt_unavailable" }, { empty: 0, error: 0 });
    expect(out).toEqual({ type: "stop", notice: "Mode hands-free berhenti — x" });
  });
  it("transient errors notify then stop on the 3rd", () => {
    const k = { empty: 0, error: 0 };
    expect(decideTranscript({ ok: false, message: "net" }, k)).toEqual({ type: "listen", notice: "net" });
    decideTranscript({ ok: false, message: "net" }, k);
    expect(decideTranscript({ ok: false, message: "net" }, k)).toMatchObject({ type: "stop" });
  });
});
