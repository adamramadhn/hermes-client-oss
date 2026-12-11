"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useBusy } from "@/hooks/use-resume";
import type { PrivacySettings } from "@/lib/voice/privacy";

/**
 * Push-to-talk recorder (Tier 1). Tap → MediaRecorder (webm/opus where the
 * browser has it, mp4/aac on Safari) → POST /api/gw/audio/transcribe → the
 * transcript is handed back for the composer to insert. Never auto-sends.
 *
 * The gateway's live STT socket (/api/audio/transcribe-stream) is not active
 * on this host, so this is batch-only by design; see docs/voice-immersive.md.
 */
export type RecorderState = "idle" | "starting" | "recording" | "transcribing";

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
const MIN_MS = 700;
const MAX_MS = 120_000;

const REASONS: Record<string, string> = {
  stt_unavailable: "Transkripsi belum aktif di server (STT belum dikonfigurasi)",
  stt_local_unavailable: "Whisper lokal tidak terjangkau — periksa layanan whisper-local",
  timeout: "Transkripsi terlalu lama — coba lagi",
  gateway_unreachable: "Gateway tidak terjangkau — coba lagi",
  unconfigured: "Token gateway belum diatur",
  too_large: "Rekaman terlalu panjang",
  unsupported_format: "Format audio tidak didukung browser ini",
};

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return MIME_CANDIDATES.find((mime) => MediaRecorder.isTypeSupported(mime));
}

/**
 * Batch STT for one recorded blob. Default: the gateway's Groq path.
 * `privacy` set → the local whisper microservice instead (audio stays on the
 * VPS; much slower, so callers surface elapsed time while it runs).
 */
export async function transcribeBlob(
  blob: Blob,
  privacy?: Pick<PrivacySettings, "mode" | "model">
): Promise<{ ok: true; text: string } | { ok: false; message: string; reason?: string }> {
  try {
    const form = new FormData();
    const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
    form.set("file", blob, `voice.${ext}`);
    const url = privacy?.mode
      ? `/api/gw/audio/transcribe-local?model=${privacy.model === "turbo" ? "turbo" : "small"}`
      : "/api/gw/audio/transcribe";
    const response = await fetch(url, { method: "POST", body: form });
    const data = (await response.json()) as { ok: boolean; transcript?: string; reason?: string };
    if (!data.ok) {
      return { ok: false, reason: data.reason, message: REASONS[data.reason ?? ""] ?? "Transkripsi gagal — coba lagi" };
    }
    return { ok: true, text: data.transcript ?? "" };
  } catch {
    return {
      ok: false,
      message: typeof navigator !== "undefined" && !navigator.onLine ? "Offline — transkripsi gagal" : "Transkripsi gagal — coba lagi",
    };
  }
}

export function useVoiceRecorder({
  onTranscript,
  onNotice,
  onStart,
  offline,
  privacy,
}: {
  onTranscript: (text: string) => void;
  onNotice: (message: string) => void;
  /** Fires the moment recording begins (barge-in: stop reply playback). */
  onStart?: () => void;
  offline: boolean;
  /** Private STT mode: local whisper instead of the gateway's Groq path. */
  privacy?: PrivacySettings;
}) {
  const [state, setState] = useState<RecorderState>("idle");
  // Recording/transcribing must never be cut by an auto-reload.
  useBusy("voice-recorder", state !== "idle");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [transcribeMs, setTranscribeMs] = useState(0);
  const stateRef = useRef<RecorderState>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);
  const tickRef = useRef<number | null>(null);
  const transcribeTickRef = useRef<number | null>(null);
  const privacyRef = useRef<PrivacySettings | undefined>(privacy);
  useEffect(() => {
    privacyRef.current = privacy;
  }, [privacy]);
  const callbacks = useRef({ onTranscript, onNotice, onStart });
  useEffect(() => {
    callbacks.current = { onTranscript, onNotice, onStart };
  }, [onTranscript, onNotice, onStart]);

  const set = (next: RecorderState) => {
    // The local whisper path is honestly slow: count up while it works.
    if (next === "transcribing") {
      setTranscribeMs(0);
      if (transcribeTickRef.current === null) {
        const startedAt = Date.now();
        transcribeTickRef.current = window.setInterval(() => {
          setTranscribeMs(Date.now() - startedAt);
        }, 250);
      }
    } else if (transcribeTickRef.current !== null) {
      window.clearInterval(transcribeTickRef.current);
      transcribeTickRef.current = null;
    }
    stateRef.current = next;
    setState(next);
  };

  const release = useCallback(() => {
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const finish = useCallback(async () => {
    const duration = Date.now() - startedAtRef.current;
    const recorder = recorderRef.current;
    const blob = new Blob(chunksRef.current, { type: recorder?.mimeType || chunksRef.current[0]?.type || "audio/webm" });
    chunksRef.current = [];
    release();
    if (cancelledRef.current) {
      set("idle");
      return;
    }
    if (duration < MIN_MS || blob.size < 1000) {
      set("idle");
      callbacks.current.onNotice("Rekaman terlalu pendek — tekan, bicara, lalu tekan lagi");
      return;
    }
    set("transcribing");
    const result = await transcribeBlob(blob, privacyRef.current);
    set("idle");
    if (!result.ok) {
      callbacks.current.onNotice(result.message);
      return;
    }
    if (!result.text.trim()) {
      callbacks.current.onNotice("Tidak ada suara yang terdeteksi");
      return;
    }
    callbacks.current.onTranscript(result.text.trim());
  }, [release]);

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (stateRef.current !== "recording" || !recorder) return;
    cancelledRef.current = false;
    if (recorder.state !== "inactive") recorder.stop();
  }, []);

  const cancel = useCallback(() => {
    const recorder = recorderRef.current;
    cancelledRef.current = true;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    else {
      release();
      set("idle");
    }
  }, [release]);

  const start = useCallback(async () => {
    if (stateRef.current !== "idle") return;
    if (offline || (typeof navigator !== "undefined" && !navigator.onLine)) {
      callbacks.current.onNotice("Offline — rekaman suara butuh koneksi ke gateway");
      return;
    }
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      callbacks.current.onNotice("Browser ini tidak mendukung perekaman suara");
      return;
    }
    set("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
    } catch (error) {
      set("idle");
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
    const mimeType = pickMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      for (const track of stream.getTracks()) track.stop();
      set("idle");
      callbacks.current.onNotice("Browser ini tidak mendukung perekaman suara");
      return;
    }
    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    cancelledRef.current = false;
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => void finish();
    recorder.start(250);
    startedAtRef.current = Date.now();
    setElapsedMs(0);
    tickRef.current = window.setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      setElapsedMs(elapsed);
      if (elapsed >= MAX_MS) stop();
    }, 250);
    set("recording");
    callbacks.current.onStart?.();
  }, [offline, finish, stop]);

  // Unmount (navigation) mid-recording: drop it and free the mic.
  useEffect(
    () => () => {
      cancelledRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      if (transcribeTickRef.current !== null) window.clearInterval(transcribeTickRef.current);
      release();
    },
    [release]
  );

  return { state, elapsedMs, transcribeMs, start, stop, cancel };
}

export function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
