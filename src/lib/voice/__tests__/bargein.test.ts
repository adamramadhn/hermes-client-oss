import { describe, expect, it } from "vitest";

import {
  bargeStep,
  BARGE_IN,
  classifyBargeText,
  newBargeState,
  type BargeAction,
} from "@/lib/voice/bargein";
import { SPEECH_END_MS } from "@/lib/voice/vad";

const step = (state = newBargeState(), rms = 0.5, dt = 30, now = 0) =>
  bargeStep(state, rms, dt, now, 0.01);

/** Feed voiced frames until the 300ms gate fires. */
function runGate(state = newBargeState(), startNow = 0) {
  let now = startNow;
  let action: BargeAction = step(state, 0.5, 30, now);
  while (action === "none") {
    now += 30;
    action = step(state, 0.5, 30, now);
  }
  expect(action).toBe("start");
  return now;
}

describe("bargeStep gate", () => {
  it("needs BARGE_IN.START_MS of sustained speech above the floor", () => {
    const s = newBargeState();
    const need = BARGE_IN.START_MS / 30;
    for (let i = 0; i < need - 1; i += 1) expect(step(s, 0.5, 30, i * 30)).toBe("none");
    expect(step(s, 0.5, 30, (need - 1) * 30)).toBe("start");
    expect(s.capturing).toBe(true);
    expect(s.voicedMs).toBeGreaterThanOrEqual(BARGE_IN.START_MS);
  });
  it("a dip below the floor resets the run", () => {
    const s = newBargeState();
    for (let i = 0; i < 9; i += 1) step(s, 0.5, 30, i * 30);
    expect(step(s, 0.0, 30, 270)).toBe("none");
    expect(s.aboveMs).toBe(0);
  });
  it("leakage at or below the floor never starts", () => {
    const s = newBargeState();
    for (let i = 0; i < 20; i += 1) expect(step(s, 0.01, 30, i * 30)).toBe("none");
    expect(s.capturing).toBe(false);
  });
});

describe("bargeStep capture", () => {
  it("ends after SPEECH_END_MS of silence, voice resets the silence run", () => {
    const s = newBargeState();
    const now = runGate(s);
    expect(step(s, 0.0, 30, now + 30)).toBe("none");
    expect(step(s, 0.5, 30, now + 60)).toBe("none"); // voice resets belowMs
    expect(s.belowMs).toBe(0);
    let action: BargeAction = step(s, 0.0, 30, now + 90);
    let at = now + 90;
    while (action === "none") {
      at += 30;
      action = step(s, 0.0, 30, at);
    }
    expect(action).toBe("end");
    expect(at - now).toBeGreaterThanOrEqual(SPEECH_END_MS);
    expect(s.capturing).toBe(false);
    expect(s.voicedMs).toBeGreaterThanOrEqual(BARGE_IN.START_MS);
  });
  it("hard-caps the capture at BARGE_IN.MAX_MS", () => {
    const s = newBargeState();
    const now = runGate(s);
    expect(step(s, 0.5, BARGE_IN.MAX_MS, now + BARGE_IN.MAX_MS)).toBe("end");
  });
});

describe("classifyBargeText", () => {
  it("resumes on empty / failed / punctuation-only transcripts", () => {
    expect(classifyBargeText(null)).toBe("resume");
    expect(classifyBargeText(undefined)).toBe("resume");
    expect(classifyBargeText("")).toBe("resume");
    expect(classifyBargeText("   ")).toBe("resume");
    expect(classifyBargeText("...")).toBe("resume");
  });
  it("resumes on ≤2 backchannel words, punctuation and case ignored", () => {
    expect(classifyBargeText("ya")).toBe("resume");
    expect(classifyBargeText("Ya.")).toBe("resume");
    expect(classifyBargeText("iya, iya")).toBe("resume");
    expect(classifyBargeText("oke")).toBe("resume");
    expect(classifyBargeText("OK")).toBe("resume");
    expect(classifyBargeText("hmm")).toBe("resume");
    expect(classifyBargeText("sip!")).toBe("resume");
    expect(classifyBargeText("uh huh")).toBe("resume");
    expect(classifyBargeText("terus aha")).toBe("resume");
  });
  it("interrupts on real speech even with backchannel words present", () => {
    expect(classifyBargeText("stop dulu")).toBe("interrupt");
    expect(classifyBargeText("ya tolong berhenti sebentar")).toBe("interrupt");
    expect(classifyBargeText("berapa jadwal besok")).toBe("interrupt");
  });
  it("interrupts when backchannel exceeds the 2-word cap", () => {
    expect(classifyBargeText("ya iya oke")).toBe("interrupt");
  });
  it("interrupts when any word is not backchannel", () => {
    expect(classifyBargeText("ya tidak")).toBe("interrupt");
    expect(classifyBargeText("oke jam")).toBe("interrupt");
  });
});
