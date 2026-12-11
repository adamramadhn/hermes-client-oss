"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { transcribeBlob } from "@/components/chat/use-voice-recorder";
import {
  bargeStep,
  BARGE_IN,
  classifyBargeText,
  newBargeState,
  type BargeState,
} from "@/lib/voice/bargein";
import {
  concat,
  decideTranscript,
  downsample,
  encodeWav,
  MIN_VOICED_MS,
  newVadState,
  resetVadCounters,
  rmsOf,
  TARGET_RATE,
  trimTail,
  vadStep,
  type VadState,
} from "@/lib/voice/vad";
import { duckPlayback } from "@/lib/voice/speech";
import { wakeLockHolder } from "@/lib/voice/wake-lock";

/**
 * Hands-free voice loop (Tahap 3-lite): batch STT, NOT realtime partials —
 * this host's STT has no live wire, so each utterance is cut by a local VAD
 * and sent through the same POST /api/gw/audio/transcribe as push-to-talk.
 *
 *   off ──start()──► starting ──mic ok──► calibrating (700 ms of "silence")
 *                                             │ floor = p95(rms)·1.3 + 0.004
 *                                             ▼
 *   ┌──────────────────────────────────► listening ◄─────────────────────┐
 *   │                                         │ rms > floor ≥ 250 ms      │
 *   │                                         ▼                           │
 *   │  voiced < 400 ms (noise) ◄──────── recording (pre-roll 500 ms)      │
 *   │                                         │ rms < floor ≥ 650 ms      │
 *   │                                         │ (SPEECH_END_MS, or 30 s)  │
 *   │                                         ▼                           │
 *   │  empty / error (streak < 3) ◄──── transcribing ──3× empty──► off    │
 *   │                                         │ text → onUtterance (auto-send)
 *   │                                         ▼                           │
 *   │                                    thinking  (agent streaming)      │
 *   │                                         │ reply done, TTS starts    │
 *   │                                         ▼                           │
 *   └────────── 400 ms grace ◄───────── speaking (TTS) ── tap = barge-in ─┘
 *
 *   speaking + "Barge-in suara" ON (toggle, default OFF):
 *     mic track stays enabled, the VAD keeps running (AEC erases the TTS).
 *     Speech sustained ≥300ms above the floor starts a capture (TTS ducked
 *     to 20%); at VAD end (or 4 s) the fragment is classified via the batch
 *     STT while STILL ducked. Backchannel / empty / failed / timeout →
 *     volume restored, playback continues. Otherwise → the tap barge-in
 *     pattern (stop playback + {"stop":true} + interrupt a RUNNING turn)
 *     and the utterance auto-submits as a normal hands-free turn.
 *
 *   any active phase ──tab hidden──► paused ──visible──► (re)listening
 *   any phase ──stop()/unmount/mic track ended──► off
 *
 * While thinking / transcribing / paused — and speaking WITHOUT the barge-in
 * toggle — the mic tracks are disabled and the VAD ignores input: the phone
 * speaker would otherwise re-trigger it (no echo-safe voice barge-in without
 * headphones). While hands-free is live a screen Wake Lock is held
 * (best-effort, silent on failure) and released when off / paused.
 * All audio stays in memory; nothing is persisted.
 */
export type HandsFreePhase =
  | "off"
  | "starting"
  | "calibrating"
  | "listening"
  | "recording"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "paused";

/* Loop timing (VAD thresholds live in lib/voice/vad). */
const POLL_MS = 30;
const PRE_ROLL_MS = 500;
const RESUME_GRACE_MS = 400;
const SEND_WAIT_MS = 15_000;

const TAP_WORKLET = `
class HandsFreeTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(2048); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("hands-free-tap", HandsFreeTap);
`;

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

interface Engine extends VadState {
  stream: MediaStream;
  ctx: AudioContext;
  analyser: AnalyserNode;
  nodes: AudioNode[];
  poll: number | null;
  rate: number;
  lastTick: number;
  preRoll: Float32Array[];
  preRollSamples: number;
  utterance: Float32Array[];
  /* Voice barge-in during playback (separate counters — the main VAD above
   * is untouched and stays off while speaking). */
  barge: BargeState;
  bargePreRoll: Float32Array[];
  bargePreRollSamples: number;
  bargeUtterance: Float32Array[];
}

export function useHandsFree({
  agentBusy,
  speaking,
  bargeIn,
  onUtterance,
  onBargeUtterance,
  onBargeMicLost,
  onNotice,
}: {
  /** Agent turn running (streaming / live turn activity). */
  agentBusy: boolean;
  /** Spoken reply playing. */
  speaking: boolean;
  /** Voice barge-in during playback (user toggle, default OFF). */
  bargeIn: boolean;
  /** Non-empty transcript → auto-send. */
  onUtterance: (text: string) => void;
  /** Barge-in classified as REAL speech: the caller runs the tap barge-in
   * (stop playback + {"stop":true} + interrupt a RUNNING turn), then this
   * text auto-sends as a normal hands-free turn (loop returns to listening). */
  onBargeUtterance: (text: string) => void;
  /** Mic permission lost mid-session while barge-in was ON: the caller turns
   * the toggle off and says so. */
  onBargeMicLost: () => void;
  onNotice: (message: string) => void;
}) {
  const [phase, setPhaseState] = useState<HandsFreePhase>("off");
  const phaseRef = useRef<HandsFreePhase>("off");
  const engineRef = useRef<Engine | null>(null);
  const streaks = useRef({ empty: 0, error: 0 });
  const sawBusy = useRef(false);
  const thinkingSince = useRef(0);
  const resumeTimer = useRef<number | null>(null);
  /** One barge classification at a time: speech landing mid-classification is
   * ignored (a double submit would be worse than a lost ~0.6 s window). */
  const classifyInFlight = useRef(false);
  const external = useRef({ agentBusy, speaking, bargeIn });
  const callbacks = useRef({ onUtterance, onBargeUtterance, onBargeMicLost, onNotice });
  useEffect(() => {
    callbacks.current = { onUtterance, onBargeUtterance, onBargeMicLost, onNotice };
  }, [onUtterance, onBargeUtterance, onBargeMicLost, onNotice]);
  useEffect(() => {
    external.current = { agentBusy, speaking, bargeIn };
  }, [agentBusy, speaking, bargeIn]);

  const setPhase = useCallback((next: HandsFreePhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const clearResume = () => {
    if (resumeTimer.current !== null) {
      window.clearTimeout(resumeTimer.current);
      resumeTimer.current = null;
    }
  };

  /** Mic tracks on/off without closing the stream (no re-prompt, instant resume). */
  const setMicLive = (live: boolean) => {
    for (const track of engineRef.current?.stream.getAudioTracks() ?? []) track.enabled = live;
  };

  const resetCapture = (engine: Engine) => {
    resetVadCounters(engine);
    engine.preRoll = [];
    engine.preRollSamples = 0;
    engine.utterance = [];
  };

  /** Drop any pending/active barge capture AND restore playback volume. */
  const resetBarge = (engine: Engine) => {
    engine.barge = newBargeState();
    engine.bargePreRoll = [];
    engine.bargePreRollSamples = 0;
    engine.bargeUtterance = [];
    duckPlayback(false);
  };

  const stop = useCallback(
    (notice?: string) => {
      clearResume();
      const engine = engineRef.current;
      engineRef.current = null;
      if (engine) {
        if (engine.poll !== null) window.clearInterval(engine.poll);
        for (const node of engine.nodes) {
          try {
            node.disconnect();
          } catch {
            // already detached
          }
        }
        for (const track of engine.stream.getTracks()) {
          track.onended = null;
          track.stop();
        }
        void engine.ctx.close().catch(() => {});
      }
      streaks.current = { empty: 0, error: 0 };
      duckPlayback(false); // a ducked barge capture never outlives the engine
      if (phaseRef.current !== "off") setPhase("off");
      if (notice) callbacks.current.onNotice(notice);
    },
    [setPhase]
  );

  const listen = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    clearResume();
    resetCapture(engine);
    resetBarge(engine);
    engine.lastTick = performance.now();
    if (engine.floor === null) {
      engine.calibration = [];
      engine.calibrationStart = performance.now();
      setMicLive(true);
      setPhase("calibrating");
      return;
    }
    setMicLive(true);
    void engine.ctx.resume().catch(() => {});
    setPhase("listening");
  }, [setPhase]);

  /** Hold the mic while the agent works / speaks; ignore whatever was
   * captured. With barge-in ON, SPEAKING is not a full hold: the mic track
   * stays enabled and the playback VAD keeps listening (the AEC erases the
   * TTS from the mic signal). */
  const hold = useCallback(
    (next: "thinking" | "speaking" | "paused" | "transcribing") => {
      const engine = engineRef.current;
      if (engine) {
        resetCapture(engine);
        resetBarge(engine);
      }
      setMicLive(next === "speaking" && external.current.bargeIn);
      setPhase(next);
    },
    [setPhase]
  );

  const finishUtterance = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const voiced = engine.voicedMs;
    const samples = trimTail(concat(engine.utterance), engine.belowMs, engine.rate);
    if (voiced < MIN_VOICED_MS || samples.length === 0) {
      listen(); // a cough / door: not an utterance, not counted
      return;
    }
    hold("transcribing");
    const blob = encodeWav(downsample(samples, engine.rate), Math.min(engine.rate, TARGET_RATE));
    const result = await transcribeBlob(blob);
    if (!engineRef.current || phaseRef.current !== "transcribing") return; // exited meanwhile
    console.debug("[voice-timing] transcript", Date.now());

    const outcome = decideTranscript(result, streaks.current);
    if (outcome.type === "stop") {
      stop(outcome.notice);
      return;
    }
    if (outcome.type === "listen") {
      if (outcome.notice) callbacks.current.onNotice(outcome.notice);
      listen();
      return;
    }
    sawBusy.current = false;
    thinkingSince.current = Date.now();
    hold("thinking");
    console.debug("[voice-timing] submit", Date.now());
    callbacks.current.onUtterance(outcome.text);
  }, [hold, listen, stop]);

  /* ---------------- barge-in classification ----------------
   * The capture is already over: TTS stays ducked while the fragment goes to
   * the existing batch endpoint, then backchannel keeps playback and real
   * speech runs the tap barge-in + auto-submit. Timeout/failure/playback-end
   * while in flight → conservative resume. */
  const finishBarge = useCallback(
    async (voicedMs: number, samples: Float32Array, rate: number) => {
      if (samples.length === 0 || voicedMs < MIN_VOICED_MS) {
        duckPlayback(false); // sub-threshold blip: voice-approval, keep playing
        return;
      }
      const blob = encodeWav(downsample(samples, rate), Math.min(rate, TARGET_RATE));
      classifyInFlight.current = true;
      let timer: number | null = null;
      try {
        const result = await Promise.race([
          transcribeBlob(blob),
          new Promise<null>((resolve) => {
            timer = window.setTimeout(() => resolve(null), BARGE_IN.CLASSIFY_TIMEOUT_MS);
          }),
        ]);
        console.debug("[voice-timing] bargein_classify", Date.now());
        // Playback ended, a tap barge-in won, or hands-free exited while the
        // request was in flight: the decision is moot — restore volume, drop
        // the capture (the mic is live again / the tap still exists).
        if (!engineRef.current || phaseRef.current !== "speaking") {
          duckPlayback(false);
          return;
        }
        const text = result && result.ok ? result.text : null;
        if (classifyBargeText(text) === "interrupt") {
          sawBusy.current = false;
          thinkingSince.current = Date.now();
          hold("thinking"); // mic off again: this utterance now submits
          console.debug("[voice-timing] submit", Date.now());
          callbacks.current.onBargeUtterance(text!.trim());
          return;
        }
        duckPlayback(false); // voice-approval: playback continues at 100%
      } finally {
        classifyInFlight.current = false;
        if (timer !== null) window.clearTimeout(timer);
      }
    },
    [hold]
  );

  /* ---------------- VAD tick ---------------- */
  const tick = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const now = performance.now();
    const dt = Math.min(200, now - engine.lastTick);
    engine.lastTick = now;
    const current = phaseRef.current;
    if (current === "speaking" && external.current.bargeIn) {
      // Playback VAD (voice barge-in): same stream, same floor, its own
      // counters. Skipped while a classification is in flight — a second
      // capture could double-submit.
      if (engine.floor === null || classifyInFlight.current) return;
      const data = new Float32Array(engine.analyser.fftSize);
      engine.analyser.getFloatTimeDomainData(data);
      const action = bargeStep(engine.barge, rmsOf(data), dt, now, engine.floor);
      if (action === "start") {
        engine.bargeUtterance = engine.bargePreRoll;
        engine.bargePreRoll = [];
        engine.bargePreRollSamples = 0;
        duckPlayback(true); // feedback + AEC aid while the capture runs
      } else if (action === "end") {
        const voiced = engine.barge.voicedMs;
        const rate = engine.rate;
        const samples = trimTail(concat(engine.bargeUtterance), engine.barge.belowMs, rate);
        engine.barge = newBargeState();
        engine.bargePreRoll = [];
        engine.bargePreRollSamples = 0;
        engine.bargeUtterance = [];
        void finishBarge(voiced, samples, rate);
      }
      return;
    }
    if (current !== "calibrating" && current !== "listening" && current !== "recording") return;

    const data = new Float32Array(engine.analyser.fftSize);
    engine.analyser.getFloatTimeDomainData(data);
    const action = vadStep(engine, current, rmsOf(data), dt, now);
    if (action === "calibrated") {
      resetCapture(engine);
      setPhase("listening");
    } else if (action === "speech-start") {
      engine.utterance = engine.preRoll;
      engine.preRoll = [];
      engine.preRollSamples = 0;
      setPhase("recording");
    } else if (action === "speech-end") {
      // Latency stages (hands-free only, epoch ms, no text content).
      console.debug("[voice-timing] vad_end", Date.now());
      void finishUtterance();
    }
  }, [finishBarge, finishUtterance, setPhase]);

  const onFrame = useCallback((frame: Float32Array) => {
    const engine = engineRef.current;
    if (!engine) return;
    const current = phaseRef.current;
    if (current === "listening") {
      engine.preRoll.push(frame);
      engine.preRollSamples += frame.length;
      const keep = (PRE_ROLL_MS / 1000) * engine.rate;
      while (engine.preRoll.length > 1 && engine.preRollSamples - engine.preRoll[0].length >= keep) {
        engine.preRollSamples -= engine.preRoll.shift()!.length;
      }
    } else if (current === "recording") {
      engine.utterance.push(frame);
    } else if (current === "speaking" && external.current.bargeIn) {
      // Voice barge-in capture: pre-roll before the gate fires, then the
      // utterance buffer once bargeStep flipped `capturing` in tick().
      if (!engine.barge.capturing) {
        engine.bargePreRoll.push(frame);
        engine.bargePreRollSamples += frame.length;
        const keep = (PRE_ROLL_MS / 1000) * engine.rate;
        while (
          engine.bargePreRoll.length > 1 &&
          engine.bargePreRollSamples - engine.bargePreRoll[0].length >= keep
        ) {
          engine.bargePreRollSamples -= engine.bargePreRoll.shift()!.length;
        }
      } else {
        engine.bargeUtterance.push(frame);
      }
    }
  }, []);

  /* ---------------- start (call inside the user's tap) ---------------- */
  const start = useCallback(async () => {
    if (phaseRef.current !== "off") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      callbacks.current.onNotice("Offline — mode hands-free butuh koneksi ke gateway");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      callbacks.current.onNotice("Browser ini tidak mendukung mode hands-free");
      return;
    }
    setPhase("starting");
    // Created inside the gesture so it starts "running" on mobile.
    const ctx = new AudioContext();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch (error) {
      void ctx.close().catch(() => {});
      setPhase("off");
      const name = error instanceof DOMException ? error.name : "";
      callbacks.current.onNotice(
        name === "NotAllowedError" || name === "SecurityError"
          ? "Izin mikrofon ditolak — buka ikon ⓘ/gembok di bilah alamat → Izin situs → Mikrofon → Izinkan"
          : name === "NotFoundError"
            ? "Mikrofon tidak ditemukan"
            : "Mikrofon tidak bisa dibuka"
      );
      return;
    }
    if ((phaseRef.current as HandsFreePhase) !== "starting") {
      // Exited while the permission prompt was up.
      for (const track of stream.getTracks()) track.stop();
      void ctx.close().catch(() => {});
      return;
    }

    try {
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      // Keep the capture node pulled by the graph without making a sound.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      mute.connect(ctx.destination);
      const nodes: AudioNode[] = [source, analyser, mute];
      if (ctx.audioWorklet) {
        const url = URL.createObjectURL(new Blob([TAP_WORKLET], { type: "application/javascript" }));
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        const tap = new AudioWorkletNode(ctx, "hands-free-tap");
        tap.port.onmessage = (event: MessageEvent<Float32Array>) => onFrame(event.data);
        source.connect(tap);
        tap.connect(mute);
        nodes.push(tap);
      } else {
        // Old engines: ScriptProcessor fallback (deprecated, still widely shipped).
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = (event) => onFrame(new Float32Array(event.inputBuffer.getChannelData(0)));
        source.connect(processor);
        processor.connect(mute);
        nodes.push(processor);
      }

      for (const track of stream.getAudioTracks()) {
        // Permission revoked mid-session / device gone. With barge-in ON the
        // toggle also turns itself off (same self-disabling pattern as the
        // spoken-reply toggle on autoplay block).
        track.onended = () => {
          const bargeWasOn = external.current.bargeIn;
          if (bargeWasOn) callbacks.current.onBargeMicLost();
          stop(bargeWasOn ? undefined : "Mikrofon terputus — mode hands-free berhenti");
        };
      }
      engineRef.current = {
        ...newVadState(performance.now()),
        stream,
        ctx,
        analyser,
        nodes,
        poll: null,
        rate: ctx.sampleRate,
        lastTick: performance.now(),
        preRoll: [],
        preRollSamples: 0,
        utterance: [],
        barge: newBargeState(),
        bargePreRoll: [],
        bargePreRollSamples: 0,
        bargeUtterance: [],
      };
      engineRef.current.poll = window.setInterval(tick, POLL_MS);
      streaks.current = { empty: 0, error: 0 };
      if (external.current.agentBusy || external.current.speaking) {
        sawBusy.current = true;
        hold(external.current.speaking ? "speaking" : "thinking");
      } else {
        listen();
        callbacks.current.onNotice("Mode hands-free aktif — diam sebentar, lalu bicara");
      }
    } catch {
      for (const track of stream.getTracks()) track.stop();
      void ctx.close().catch(() => {});
      engineRef.current = null;
      setPhase("off");
      callbacks.current.onNotice("Mode hands-free gagal dimulai di browser ini");
    }
  }, [hold, listen, onFrame, setPhase, stop, tick]);

  /* ---------------- agent / TTS gating ---------------- */
  useEffect(() => {
    const current = phase;
    if (current === "off" || current === "starting" || current === "paused" || current === "transcribing") return;
    if (agentBusy || speaking) {
      clearResume();
      sawBusy.current = true;
      const next = speaking ? "speaking" : "thinking";
      if (current !== next) hold(next);
      return;
    }
    if (current !== "thinking" && current !== "speaking") return;
    // Just sent and the turn hasn't started yet: wait for it (bounded).
    const waited = Date.now() - thinkingSince.current;
    const delay = current === "thinking" && !sawBusy.current ? Math.max(RESUME_GRACE_MS, SEND_WAIT_MS - waited) : RESUME_GRACE_MS;
    clearResume();
    resumeTimer.current = window.setTimeout(() => {
      resumeTimer.current = null;
      if (external.current.agentBusy || external.current.speaking) return;
      if (phaseRef.current === "thinking" || phaseRef.current === "speaking") listen();
    }, delay);
    return clearResume;
  }, [phase, agentBusy, speaking, hold, listen]);

  /* ---------------- tab hidden → pause ---------------- */
  useEffect(() => {
    const onVisibility = () => {
      const current = phaseRef.current;
      if (document.hidden) {
        if (current === "listening" || current === "recording" || current === "calibrating") hold("paused");
        return;
      }
      if (current !== "paused") return;
      // Back: let the gating effect decide (busy → thinking/speaking, idle → listen).
      sawBusy.current = true;
      thinkingSince.current = 0;
      if (external.current.agentBusy || external.current.speaking) {
        hold(external.current.speaking ? "speaking" : "thinking");
      } else {
        listen();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [hold, listen]);

  /* ---------------- voice barge-in toggle (live changes) ---------------- */
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (phaseRef.current === "speaking") {
      // Turning it ON mid-playback: arm the capture + enable the track right
      // away (hold() keeps it muted until now). Turning it OFF: exactly the
      // old behavior again — track off, capture dropped, volume restored.
      resetBarge(engine);
      setMicLive(bargeIn);
    } else if (!bargeIn) {
      resetBarge(engine); // drop a pending capture + restore volume
    }
    // resetBarge/setMicLive read engineRef only; bargeIn is the trigger.
  }, [bargeIn]);

  /* ---------------- Wake Lock (hands-free live) ----------------
   * Best-effort: unsupported/denied/lost locks never change voice behavior.
   * Released when off / paused; the holder itself re-acquires after the
   * browser drops the lock on tab-hide while hands-free is still live. */
  useEffect(() => {
    if (phase === "off" || phase === "paused") {
      wakeLockHolder.release();
      return;
    }
    void wakeLockHolder.acquire();
  }, [phase]);

  /* Leaving the page (route change / unmount) exits. */
  useEffect(() => () => stop(), [stop]);

  return { phase, active: phase !== "off", start, stop };
}

export const HANDS_FREE_LABEL: Record<HandsFreePhase, string> = {
  off: "mati",
  starting: "menyiapkan…",
  calibrating: "menyiapkan…",
  listening: "mendengarkan…",
  recording: "merekam…",
  transcribing: "memikirkan…",
  thinking: "memikirkan…",
  speaking: "berbicara…",
  paused: "dijeda",
};
