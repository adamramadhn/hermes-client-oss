"use client";

/**
 * Spoken replies (Tier 2). Off on every page load: audio may only start
 * after a tap in this session, so the toggle tap is the unlock.
 *
 * Two output paths share the `speaking` state:
 *   - batch: `ReplySpeaker` over the resolved SpeechTransport (gateway POST
 *     per chunk, or the device voice) — always available, and the fallback.
 *   - streaming: `GatewayStreamSpeaker` when the transport is gateway audio.
 *     Reply deltas are fed into the gateway speak-stream socket while the LLM
 *     generates (speech overlaps generation); any failure falls back to the
 *     batch path for the text not yet spoken (see speech.ts contract).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { handsFreeFiller, primeFillerAudio } from "@/lib/voice/filler";
import {
  AutoplayBlockedError,
  GatewayStreamSpeaker,
  ReplySpeaker,
  resolveIndonesianTransport,
  unlockSpeechOutput,
} from "@/lib/voice/speech";
import { getVoiceStyle } from "@/lib/voice/voice-style";

function warmGatewayTts(active: boolean) {
  void fetch("/api/gw/audio/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ warm: active }),
  }).catch(() => {});
}

export function useReplySpeech(notify: (message: string) => void) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  /** Reply audio muted (hands-free mute button). Ref-mirrored so the gates
   * below read it inside stable callbacks. */
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  const speakerRef = useRef<ReplySpeaker | null>(null);
  const streamRef = useRef<GatewayStreamSpeaker | null>(null);

  /** Barge-in: cut batch playback AND the streaming session ({"stop":true}
   * reaches the gateway → synthesis stops server-side). Also cuts the
   * hands-free filler — a barge-in must leave silence immediately. */
  const stop = useCallback(() => {
    handsFreeFiller.cancel();
    streamRef.current?.stop();
    speakerRef.current?.stop();
  }, []);

  const disable = useCallback(
    (notice?: string) => {
      const speaker = speakerRef.current;
      speakerRef.current = null;
      handsFreeFiller.cancel();
      streamRef.current?.stop();
      streamRef.current = null;
      speaker?.stop();
      if (speaker?.transport.engine === "gateway") warmGatewayTts(false);
      setEnabled(false);
      setSpeaking(false);
      if (notice) notify(notice);
    },
    [notify]
  );

  /* ---------------- hands-free mute (reply audio only) ----------------
   * Muting is NOT a barge-in: the running turn keeps going, the mic/VAD loop
   * is untouched, the voice barge-in pref is separate. What IS cut now: the
   * streamed reply (local PCM + synthesis, session stays open), the batch
   * speaker (nothing server-side to stop) and the filler. While muted every
   * later piece of reply audio is dropped at its gate; unmute applies from
   * the next synthesis — no replay of muted-away text. */
  const setMuted = useCallback((next: boolean) => {
    if (mutedRef.current === next) return;
    mutedRef.current = next;
    setMutedState(next);
    if (next) {
      handsFreeFiller.cancel();
      streamRef.current?.setMuted(true);
      speakerRef.current?.stop();
    } else {
      streamRef.current?.setMuted(false);
    }
  }, []);

  /** Hands-free exit resets the mute (per-session state, never persisted). */
  const resetMute = useCallback(() => setMuted(false), [setMuted]);

  const toggleMute = useCallback(() => setMuted(!mutedRef.current), [setMuted]);

  const toggle = useCallback(() => {
    if (speakerRef.current) {
      disable("Suara balasan mati");
      return;
    }
    unlockSpeechOutput(); // synchronously, inside this tap
    setBusy(true);
    void resolveIndonesianTransport().then((transport) => {
      setBusy(false);
      if (!transport) {
        notify(
          "Suara bahasa Indonesia belum tersedia: TTS server memakai suara Inggris dan perangkat ini tidak punya suara id-ID"
        );
        return;
      }
      speakerRef.current = new ReplySpeaker(transport, {
        // Batch audio has no first-audio event: cancel the filler as soon as
        // the reply path engages playback, so the two can never overlap.
        onSpeaking: (speaking) => {
          setSpeaking(speaking);
          if (speaking) handsFreeFiller.cancel();
        },
        onError: (error) => {
          if (error instanceof AutoplayBlockedError) {
            disable("Browser memblokir suara — ketuk ikon speaker lagi untuk mengizinkan");
          } else {
            notify("Suara balasan gagal diputar");
          }
        },
      });
      if (transport.engine === "gateway") {
        // Streaming replies ride the gateway speak-stream socket; the batch
        // transport stays mounted as the fallback path.
        streamRef.current = new GatewayStreamSpeaker({
          onSpeaking: setSpeaking,
          onFirstAudio: () => handsFreeFiller.cancel(),
          onFallback: (remaining) => {
            if (mutedRef.current) return; // muted: dropped honestly, no replay
            if (remaining.trim()) speakerRef.current?.speak(remaining);
          },
          onReplyFallback: (full) => {
            if (mutedRef.current) return;
            speakerRef.current?.speakReply(full, getVoiceStyle());
          },
        });
        warmGatewayTts(true);
      }
      setEnabled(true);
      notify(transport.engine === "gateway" ? "Suara balasan aktif" : "Suara balasan aktif (suara perangkat)");
    });
  }, [disable, notify]);

  /** Speak a finished reply if spoken replies are on (and not muted). */
  const speak = useCallback((text: string) => {
    if (mutedRef.current) return;
    speakerRef.current?.speakReply(text, getVoiceStyle());
  }, []);

  /** Hands-free entry tap: unlock audio if already on, else turn it on. */
  const ensureOn = useCallback(() => {
    if (speakerRef.current) unlockSpeechOutput();
    else toggle();
  }, [toggle]);

  /** Re-assert the TTS engine lease (hands-free start, even when the toggle
   * has been on for a while). No-op without gateway audio. */
  const warm = useCallback(() => {
    if (speakerRef.current?.transport.engine === "gateway") warmGatewayTts(true);
  }, []);

  /* ---------------- instant filler (hands-free) ----------------
     Plays "Sebentar ya, saya proses dulu..." when a turn is slow to produce
     audio. It runs on its OWN speak-stream path — never through the reply
     speakers above, so the §9 fallback contract is untouched. At most once
     per turn; cut the moment reply audio starts. */

  /** Hands-free submit: arm the once-per-turn filler (never while muted). */
  const armFiller = useCallback(() => {
    if (mutedRef.current) return;
    handsFreeFiller.arm();
  }, []);

  /** Reply audio / barge-in / hands-free exit: cut the filler now. */
  const cancelFiller = useCallback(() => handsFreeFiller.cancel(), []);

  /** Hands-free ON: pre-synthesize the filler PCM (fire-and-forget; silent on
   * failure — the cache then fills after the first real use). */
  const primeFiller = useCallback(() => primeFillerAudio(), []);

  /* ---------------- streaming reply API (gateway transport only) ---------------- */

  /** True when replies ride the gateway-stream transport (voice on, server TTS). */
  const streamActive = useCallback(() => streamRef.current !== null, []);

  /** Open this reply's stream session (idempotent; lazily on first delta). */
  const beginStream = useCallback(() => streamRef.current?.beginReply(), []);

  /** Feed one reply delta into the socket while the LLM generates. */
  const feedStream = useCallback((delta: string) => {
    const stream = streamRef.current;
    if (!stream) return;
    stream.beginReply();
    stream.appendDelta(delta);
  }, []);

  /**
   * The reply text is complete. Returns true when the streaming transport
   * handled it (streamed, continued a delivered fallback, or kept a barged-in
   * reply muted); false → caller uses the normal batch speakReply path.
   */
  const finishStream = useCallback((fullText: string): boolean => {
    const stream = streamRef.current;
    if (!stream) return false;
    return stream.finishReply(fullText);
  }, []);

  /** Cut the current streamed reply deliberately (turn boundary / tool
   * commentary): no batch fallback. */
  const stopStream = useCallback(() => streamRef.current?.stop(), []);

  useEffect(() => () => {
    streamRef.current?.stop();
    speakerRef.current?.stop();
  }, []);

  return {
    enabled,
    busy,
    speaking,
    muted,
    stop,
    toggle,
    speak,
    ensureOn,
    warm,
    streamActive,
    beginStream,
    feedStream,
    finishStream,
    stopStream,
    armFiller,
    cancelFiller,
    primeFiller,
    setMuted,
    resetMute,
    toggleMute,
  };
}
