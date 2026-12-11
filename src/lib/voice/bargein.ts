/**
 * Voice barge-in during playback (user toggle, default OFF). Pure pieces —
 * no DOM / Web Audio — so the gate, the capture cap and the transcript
 * classifier are unit-testable; `use-hands-free` owns the mic, the timers and
 * the ducking call into speech.ts.
 *
 * Approach (conservative pipeline, ported from the owner's own project): during SPEAKING only,
 * the mic track stays enabled and the VAD is still fed from the SAME stream
 * (getUserMedia uses echoCancellation: true — the browser's AEC erases the
 * phone speaker from the mic signal; that is the foundation of this
 * experiment). Speech sustained above the existing VAD floor starts a
 * capture; when it ends (VAD end / 4 s cap) the fragment goes to the existing
 * batch endpoint (POST /api/gw/audio/transcribe) for classification WHILE the
 * TTS stays ducked. Backchannel → volume restored, playback continues;
 * anything else → the bundle-A bargeIn pattern (stop playback + {"stop":true}
 * + interrupt a RUNNING turn) and the utterance is auto-submitted as a normal
 * hands-free turn.
 *
 * RISIKO: kualitas AEC berbeda per perangkat. Bila echo suara speaker lolos
 * di perangkat user, yang menahan salah-potong adalah gate START_MS
 * (speech berkelanjutan di atas floor) plus klasifikasi teks: transkrip
 * kosong/gagal, atau ≤2 kata seluruhnya backchannel, SELALU kembali ke
 * playback penuh tanpa interrupt. Bila keduanya tetap tembus (TTS fragment
 * yang lolos AEC dan tertranskripsi sebagai kalimat), barge-in memotong
 * balasan secara keliru — matikan toggle di sheet pengaturan suara.
 */

export const BARGE_IN = {
  /** Speech sustained above the VAD floor during playback before a capture
   * starts (the anti-echo gate: short leakage never cuts). */
  START_MS: 300,
  /** Hard cap on one captured barge-in utterance. */
  MAX_MS: 4000,
  /** TTS gain while a barge capture/classification is pending (ducking). */
  DUCK_LEVEL: 0.2,
  /** setTargetAtTime time constant for the duck/restore ramp, seconds. */
  DUCK_TIME_CONSTANT_S: 0.08,
  /** Classification request budget; timeout/failure → conservative resume. */
  CLASSIFY_TIMEOUT_MS: 3000,
  /** A transcript of at most this many words can count as backchannel. */
  MAX_BACKCHANNEL_WORDS: 2,
  /** Voice-approval words (Indonesian); see classifyBargeText. */
  BACKCHANNEL_WORDS: [
    "ya",
    "iya",
    "oke",
    "ok",
    "hmm",
    "hm",
    "sip",
    "siap",
    "lanjut",
    "terus",
    "oh",
    "aha",
    "heeh",
    "uh",
    "huh",
  ],
} as const;

/* End-of-speech silence reuses the hands-free VAD end. */
import { SPEECH_END_MS } from "@/lib/voice/vad";

const BACKCHANNEL = new Set<string>(BARGE_IN.BACKCHANNEL_WORDS);

/* ------------------------------------------------------------------ */
/* Playback VAD (separate counters — the main VAD stays untouched)     */
/* ------------------------------------------------------------------ */

export interface BargeState {
  /** Sustained-above-floor time while waiting to start a capture. */
  aboveMs: number;
  /** Silence inside an active capture (VAD end). */
  belowMs: number;
  /** Voiced ms inside an active capture. */
  voicedMs: number;
  /** performance.now() of the capture start. */
  recordStart: number;
  capturing: boolean;
}

export function newBargeState(): BargeState {
  return { aboveMs: 0, belowMs: 0, voicedMs: 0, recordStart: 0, capturing: false };
}

export type BargeAction = "none" | "start" | "end";

/** Advance the playback VAD by one poll. Mutates `state` (hot path ~33 Hz). */
export function bargeStep(state: BargeState, rms: number, dt: number, now: number, floor: number): BargeAction {
  if (!state.capturing) {
    state.aboveMs = rms > floor ? state.aboveMs + dt : 0;
    if (state.aboveMs < BARGE_IN.START_MS) return "none";
    state.voicedMs = state.aboveMs;
    state.aboveMs = 0; // the gate must re-arm from zero after a capture
    state.belowMs = 0;
    state.recordStart = now;
    state.capturing = true;
    return "start";
  }
  if (rms > floor) {
    state.belowMs = 0;
    state.voicedMs += dt;
  } else {
    state.belowMs += dt;
  }
  const ended = state.belowMs >= SPEECH_END_MS || now - state.recordStart >= BARGE_IN.MAX_MS;
  if (ended) {
    state.capturing = false;
    return "end";
  }
  return "none";
}

/* ------------------------------------------------------------------ */
/* Transcript classifier                                               */
/* ------------------------------------------------------------------ */

export type BargeDecision = "resume" | "interrupt";

/**
 * Transcript → decision. Empty / failed transcription, or ≤2 words that are
 * ALL backchannel, count as the user's voice approving itself: playback
 * resumes ("resume"). Anything else is a real interruption ("interrupt").
 */
export function classifyBargeText(text: string | null | undefined): BargeDecision {
  const clean = (text ?? "").trim();
  if (!clean) return "resume";
  const words = clean
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length === 0) return "resume"; // punctuation-only transcript
  if (words.length <= BARGE_IN.MAX_BACKCHANNEL_WORDS && words.every((word) => BACKCHANNEL.has(word))) {
    return "resume";
  }
  return "interrupt";
}
