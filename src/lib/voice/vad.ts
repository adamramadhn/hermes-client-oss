/**
 * Pure pieces of the hands-free loop: energy VAD, PCM/WAV helpers and the
 * transcript-outcome rules. No DOM / Web Audio here so it is unit-testable;
 * `use-hands-free` owns the mic, timers and React state.
 */

/* VAD parameters (see use-hands-free diagram). */
export const CALIBRATION_MS = 700;
export const FLOOR_MULTIPLIER = 1.3;
export const FLOOR_OFFSET = 0.004;
export const FLOOR_MIN = 0.006;
export const FLOOR_MAX = 0.12;
export const SPEECH_START_MS = 250;
/**
 * End-of-speech silence before an utterance is cut. 650 ms (was 900): STT is
 * now fast (Groq ≈ 0.6 s), so the tail wait dominated hands-free latency and
 * every extra half-second of silence was pure dead air before the transcript.
 * 650 ms still clears trailing syllables and breaths on the phone speaker;
 * thresholds, pre-roll, echo-guard and the 30 s cap are unchanged.
 */
export const SPEECH_END_MS = 650;
export const TAIL_KEEP_MS = 400;
export const MIN_VOICED_MS = 400;
export const MAX_UTTERANCE_MS = 30_000;
export const MAX_EMPTY_STREAK = 3;
export const TARGET_RATE = 16_000;

export type VadPhase = "calibrating" | "listening" | "recording";

export interface VadState {
  floor: number | null;
  calibration: number[];
  calibrationStart: number;
  aboveMs: number;
  belowMs: number;
  voicedMs: number;
  recordStart: number;
}

export type VadAction = "none" | "calibrated" | "speech-start" | "speech-end";

export function newVadState(now: number): VadState {
  return { floor: null, calibration: [], calibrationStart: now, aboveMs: 0, belowMs: 0, voicedMs: 0, recordStart: 0 };
}

export function resetVadCounters(state: VadState) {
  state.aboveMs = 0;
  state.belowMs = 0;
  state.voicedMs = 0;
}

export function rmsOf(data: Float32Array): number {
  if (data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
  return Math.sqrt(sum / data.length);
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/** Noise floor from calibration samples: p95·1.3 + 0.004, clamped. */
export function floorFrom(samples: number[]): number {
  const floor = percentile(samples, 0.95) * FLOOR_MULTIPLIER + FLOOR_OFFSET;
  return Math.min(FLOOR_MAX, Math.max(FLOOR_MIN, floor));
}

/**
 * Advance the VAD by one poll. Mutates `state` (hot path, ~33 Hz) and tells
 * the caller which transition to perform.
 */
export function vadStep(state: VadState, phase: VadPhase, rms: number, dt: number, now: number): VadAction {
  if (phase === "calibrating") {
    state.calibration.push(rms);
    if (now - state.calibrationStart < CALIBRATION_MS) return "none";
    state.floor = floorFrom(state.calibration);
    resetVadCounters(state);
    return "calibrated";
  }
  const floor = state.floor ?? FLOOR_MIN;
  if (phase === "listening") {
    state.aboveMs = rms > floor ? state.aboveMs + dt : 0;
    if (state.aboveMs < SPEECH_START_MS) return "none";
    state.voicedMs = state.aboveMs;
    state.belowMs = 0;
    state.recordStart = now;
    return "speech-start";
  }
  if (rms > floor) {
    state.belowMs = 0;
    state.voicedMs += dt;
  } else {
    state.belowMs += dt;
  }
  return state.belowMs >= SPEECH_END_MS || now - state.recordStart >= MAX_UTTERANCE_MS ? "speech-end" : "none";
}

/* ------------------------------------------------------------------ */
/* PCM helpers (in-memory WAV)                                         */
/* ------------------------------------------------------------------ */

export function concat(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Drop trailing silence beyond TAIL_KEEP_MS. */
export function trimTail(samples: Float32Array, belowMs: number, rate: number): Float32Array {
  const extra = Math.max(0, belowMs - TAIL_KEEP_MS);
  const trim = Math.floor((extra / 1000) * rate);
  return trim > 0 && trim < samples.length ? samples.subarray(0, samples.length - trim) : samples;
}

export function downsample(input: Float32Array, from: number, to = TARGET_RATE): Float32Array {
  if (from <= to) return input;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

export function encodeWav(samples: Float32Array, rate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/* ------------------------------------------------------------------ */
/* Transcript outcome                                                  */
/* ------------------------------------------------------------------ */

export type TranscriptResult = { ok: true; text: string } | { ok: false; message: string; reason?: string };

export interface Streaks {
  empty: number;
  error: number;
}

export type TranscriptOutcome =
  | { type: "send"; text: string }
  | { type: "listen"; notice?: string }
  | { type: "stop"; notice: string };

/** What the loop does after STT returns. Mutates `streaks`. */
export function decideTranscript(result: TranscriptResult, streaks: Streaks): TranscriptOutcome {
  if (!result.ok) {
    if (result.reason === "stt_unavailable" || result.reason === "unconfigured") {
      return { type: "stop", notice: `Mode hands-free berhenti — ${result.message}` };
    }
    streaks.error += 1;
    if (streaks.error >= MAX_EMPTY_STREAK) return { type: "stop", notice: `Mode hands-free dijeda — ${result.message}` };
    return { type: "listen", notice: result.message };
  }
  streaks.error = 0;
  const text = result.text.trim();
  if (!text) {
    streaks.empty += 1;
    if (streaks.empty >= MAX_EMPTY_STREAK) {
      return { type: "stop", notice: "Mode hands-free dijeda — tidak ada suara terdeteksi" };
    }
    return { type: "listen" };
  }
  streaks.empty = 0;
  return { type: "send", text };
}
