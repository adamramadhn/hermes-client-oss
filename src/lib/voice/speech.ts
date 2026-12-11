/**
 * Spoken replies (Tier 2). Browser-only.
 *
 * The UI talks to `ReplySpeaker` only; HOW audio is produced is a
 * `SpeechTransport`:
 *   - `gateway`: POST /api/gw/audio/speak → gateway `POST /api/audio/speak`
 *     (non-streaming, one request per chunk, next chunk prefetched while the
 *     current one plays). Used only when the host's TTS voice is declared
 *     Indonesian (`VOICE_GATEWAY_TTS_LANG=id`): the gateway takes `{text}` only
 *     and its default Edge voice is en-US-AriaNeural.
 *   - `device`: the phone's own speechSynthesis with an id-ID voice.
 * Streaming replies bypass the pull-based SpeechTransport interface entirely:
 * `GatewayStreamSpeaker` feeds reply deltas into the gateway's speak-stream
 * socket (via the PWA relay) while the LLM is still generating, and schedules
 * the sentence PCM the moment it arrives — speech overlaps generation. Any
 * failure falls back to the batch transports above for the text not yet
 * spoken. See docs/voice-immersive.md.
 */

import { BARGE_IN } from "@/lib/voice/bargein";
import { periksaSesiSetelahPutus } from "@/lib/auth/sesi-akses";
import { normalizeSpokenText } from "@/lib/voice/spoken-text";
import { getVoiceStyle, spokenTextFor, type VoiceStyle } from "@/lib/voice/voice-style";

export type SpeechEngine = "gateway" | "device";

export interface SpeechClip {
  /** Resolves when the clip finished (or was stopped); rejects on autoplay block. */
  play(signal: AbortSignal): Promise<void>;
}

export interface SpeechTransport {
  readonly engine: SpeechEngine;
  /** Must run inside the user's tap (autoplay unlock). */
  unlock(): void;
  prepare(text: string, signal: AbortSignal): Promise<SpeechClip>;
  stop(): void;
}

export class AutoplayBlockedError extends Error {
  constructor() {
    super("autoplay blocked");
    this.name = "AutoplayBlockedError";
  }
}

/* ------------------------------------------------------------------ */
/* Text → speakable chunks                                             */
/* ------------------------------------------------------------------ */

const MAX_CHUNK = 450;
const FIRST_CHUNK = 220;

function splitSentences(text: string, max: number): string[] {
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+["')\]]*|$)\s*/g) ?? [text];
  const out: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && (current + sentence).length > max) {
      out.push(current.trim());
      current = "";
    }
    current += sentence;
    while (current.length > max) {
      // A single run-on "sentence": cut at the last space before the cap.
      const cut = current.lastIndexOf(" ", max) > 40 ? current.lastIndexOf(" ", max) : max;
      out.push(current.slice(0, cut).trim());
      current = current.slice(cut);
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Join lines with a spoken pause: a line without end punctuation gets a period. */
function joinLines(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index, all) => (index < all.length - 1 && !/[.!?…:;,]$/.test(line) ? `${line}.` : line))
    .join(" ");
}

/** Markdown reply → paragraph-sized plain-text chunks (first one short so playback starts fast). */
export function speechChunks(markdown: string): string[] {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, "\n\n(blok kode dilewati)\n\n")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "tautan")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\|?[-:| ]{3,}\|?\s*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/(\*\*|__|\*|_|~~)(\S[\s\S]*?\S|\S)\1/g, "$2");

  const paragraphs = plain
    .split(/\n{2,}/)
    .map((p) => joinLines(p.split("\n")))
    .filter((p) => /[\p{L}\p{N}]/u.test(p))
    // Spoken normalization (emoji/symbols, Indonesian abbreviations, Rp/%/
    // units, brands): applied per paragraph so paragraph boundaries survive.
    // Only what leaves for TTS is normalized — screen text is untouched.
    .map((p) => normalizeSpokenText(p))
    .filter((p) => /[\p{L}\p{N}]/u.test(p));

  const chunks: string[] = [];
  for (const paragraph of paragraphs) {
    const limit = chunks.length === 0 ? FIRST_CHUNK : MAX_CHUNK;
    const pieces = paragraph.length > limit ? splitSentences(paragraph, limit) : [paragraph];
    for (const piece of pieces) {
      const last = chunks[chunks.length - 1];
      // Glue short headings/list lines onto the previous chunk.
      if (last && chunks.length > 1 && last.length + piece.length < 160) {
        chunks[chunks.length - 1] = joinLines([last, piece]);
      } else {
        chunks.push(piece);
      }
    }
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/* Transports                                                          */
/* ------------------------------------------------------------------ */

// 0.1 s of silence: playing it inside the tap unlocks the shared <audio>.
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

function abortError(): DOMException {
  return new DOMException("aborted", "AbortError");
}

let shared: HTMLAudioElement | null = null;

/** One <audio> for every reply: unlocked once inside a tap, reused after. */
function sharedAudio(): HTMLAudioElement {
  if (!shared) {
    shared = new Audio();
    shared.preload = "auto";
  }
  return shared;
}

/**
 * Call synchronously inside the user's tap, BEFORE any await: unlocks the
 * shared <audio>, primes speechSynthesis and resumes the shared AudioContext
 * (raw-PCM playback of the streaming transport), whichever engine ends up
 * used.
 */
export function unlockSpeechOutput() {
  const audio = sharedAudio();
  audio.src = SILENT_WAV;
  void audio.play().catch(() => {});
  try {
    void sharedAudioContext().resume().catch(() => {});
  } catch {
    // AudioContext unavailable — the streaming transport reports its own error.
  }
  if ("speechSynthesis" in window) {
    const primer = new SpeechSynthesisUtterance(" ");
    primer.volume = 0;
    window.speechSynthesis.speak(primer);
  }
}

/* Shared AudioContext for int16-PCM playback (streaming transport). Created
 * inside the tap via unlockSpeechOutput so mobile engines start it "running". */
let sharedContext: AudioContext | null = null;

function sharedAudioContext(): AudioContext {
  if (!sharedContext || sharedContext.state === "closed") sharedContext = new AudioContext();
  return sharedContext;
}

/** The shared PCM playback context, exposed for the hands-free filler player
 * (filler.ts): filler and replies share one AudioContext unlocked inside the
 * user's tap. */
export function sharedStreamContext(): AudioContext {
  return sharedAudioContext();
}

/* ---------------- playback ducking (voice barge-in) ----------------
 * ONE gain node rides the shared AudioContext: every PCM playback source
 * (streamed reply, filler) connects here instead of ctx.destination, so the
 * hands-free barge-in can lower TTS smoothly (setTargetAtTime) while the mic
 * keeps listening — ducking helps the AEC AND tells the user they were
 * heard. The batch <audio> element is ducked via its volume; the device
 * speechSynthesis voice is NOT ducked (utterance volume is fixed at
 * creation) — that path is fallback-only and keeps the tap barge-in. */
let duckNode: { ctx: AudioContext; node: GainNode } | null = null;
/** Whether the batch <audio> element is currently ducked (avoids touching —
 * and thus creating — the shared element on every no-op restore). */
let audioDucked = false;

/** The node every playback source must connect into (lazily created). */
export function sharedPlaybackInput(ctx: AudioContext): AudioNode {
  const existing = duckNode;
  if (existing && existing.ctx === ctx && ctx.state !== "closed") return existing.node;
  const node = ctx.createGain();
  node.gain.value = 1;
  node.connect(ctx.destination);
  duckNode = { ctx, node };
  return node;
}

/** Smoothly lower playback to BARGE_IN.DUCK_LEVEL and back to 1. No-op
 * before the first PCM playback created the node. */
export function duckPlayback(ducked: boolean) {
  const current = duckNode;
  const level = ducked ? BARGE_IN.DUCK_LEVEL : 1;
  if (current && current.ctx.state !== "closed") {
    const { ctx, node } = current;
    try {
      if (ctx.state === "running") {
        node.gain.setTargetAtTime(level, ctx.currentTime, BARGE_IN.DUCK_TIME_CONSTANT_S);
      } else {
        node.gain.value = level; // suspended: currentTime is frozen
      }
    } catch {
      // Ducking is best-effort feedback; playback itself is unaffected.
    }
  }
  if (ducked !== audioDucked) {
    try {
      sharedAudio().volume = level;
      audioDucked = ducked;
    } catch {
      // <audio> unavailable — same best-effort rule.
    }
  }
}

/** int16 samples → mono AudioBuffer at `rate` (0 → the context's own rate). */
export function pcmBuffer(samples: Int16Array, rate: number, ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, samples.length, rate || ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index] / 32768;
  return buffer;
}

/** Base64 PCM int16 little-endian → samples (stray odd byte dropped). */
export function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const evenBytes = bytes.byteLength - (bytes.byteLength % 2);
  return new Int16Array(bytes.buffer, 0, evenBytes / 2);
}

export class GatewayTransport implements SpeechTransport {
  readonly engine = "gateway" as const;
  private audio = sharedAudio();

  unlock() {
    unlockSpeechOutput();
  }

  async prepare(text: string, signal: AbortSignal): Promise<SpeechClip> {
    const response = await fetch("/api/gw/audio/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal,
    });
    if (!response.ok) throw new Error(`speak failed (${response.status})`);
    const url = URL.createObjectURL(await response.blob());
    const audio = this.audio;
    return {
      play: (playSignal) =>
        new Promise<void>((resolve, reject) => {
          const done = () => {
            audio.onended = null;
            audio.onerror = null;
            playSignal.removeEventListener("abort", onAbort);
            URL.revokeObjectURL(url);
          };
          const onAbort = () => {
            audio.pause();
            done();
            resolve();
          };
          if (playSignal.aborted) {
            URL.revokeObjectURL(url);
            resolve();
            return;
          }
          playSignal.addEventListener("abort", onAbort);
          audio.onended = () => {
            done();
            resolve();
          };
          audio.onerror = () => {
            done();
            reject(new Error("audio playback failed"));
          };
          audio.src = url;
          audio.play().catch((error: unknown) => {
            done();
            reject(error instanceof DOMException && error.name === "NotAllowedError" ? new AutoplayBlockedError() : error);
          });
        }),
    };
  }

  stop() {
    this.audio.pause();
  }
}

/** Indonesian voices report "id-ID", "id_ID" or (older Android) "in-ID". */
export function isIndonesianVoice(voice: SpeechSynthesisVoice): boolean {
  return /^(id|in)([-_]|$)/i.test(voice.lang);
}

export function findIndonesianVoice(timeoutMs = 1500): Promise<SpeechSynthesisVoice | null> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return Promise.resolve(null);
  const pick = () => {
    const voices = window.speechSynthesis.getVoices().filter(isIndonesianVoice);
    return voices.find((v) => v.localService) ?? voices[0] ?? null;
  };
  const now = pick();
  if (now || window.speechSynthesis.getVoices().length > 0) return Promise.resolve(now);
  // Voices load asynchronously on first access.
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.speechSynthesis.removeEventListener("voiceschanged", onChange);
      resolve(pick());
    }, timeoutMs);
    const onChange = () => {
      window.clearTimeout(timer);
      window.speechSynthesis.removeEventListener("voiceschanged", onChange);
      resolve(pick());
    };
    window.speechSynthesis.addEventListener("voiceschanged", onChange);
  });
}

export class DeviceTransport implements SpeechTransport {
  readonly engine = "device" as const;

  constructor(private voice: SpeechSynthesisVoice) {}

  unlock() {
    unlockSpeechOutput();
  }

  async prepare(text: string): Promise<SpeechClip> {
    const voice = this.voice;
    return {
      play: (signal) =>
        new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.voice = voice;
          utterance.lang = voice.lang;
          const onAbort = () => {
            window.speechSynthesis.cancel();
            resolve();
          };
          signal.addEventListener("abort", onAbort, { once: true });
          utterance.onend = () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          };
          utterance.onerror = (event) => {
            signal.removeEventListener("abort", onAbort);
            if (event.error === "interrupted" || event.error === "canceled") resolve();
            else reject(event.error === "not-allowed" ? new AutoplayBlockedError() : new Error(event.error));
          };
          window.speechSynthesis.speak(utterance);
        }),
    };
  }

  stop() {
    window.speechSynthesis.cancel();
  }
}

/* ------------------------------------------------------------------ */
/* Player                                                              */
/* ------------------------------------------------------------------ */

export class ReplySpeaker {
  private controller: AbortController | null = null;

  constructor(
    readonly transport: SpeechTransport,
    private readonly events: {
      onSpeaking: (speaking: boolean) => void;
      onError: (error: unknown) => void;
    }
  ) {}

  /** Speak text verbatim (chunked), replacing anything still playing. */
  speak(markdown: string) {
    this.speakResolved(Promise.resolve(markdown));
  }

  /**
   * Speak an assistant reply in the chosen style: the summary / cleaned text is
   * resolved inside the same run, so `speaking` is already true while the
   * summarizer works (hands-free stays muted) and a stop cancels both.
   */
  speakReply(markdown: string, style: VoiceStyle) {
    this.stop();
    const controller = new AbortController();
    this.controller = controller;
    void this.run(spokenTextFor(markdown, style, controller.signal), controller);
  }

  private speakResolved(text: Promise<string>) {
    this.stop();
    const controller = new AbortController();
    this.controller = controller;
    void this.run(text, controller);
  }

  private async run(textPromise: Promise<string>, controller: AbortController) {
    const { signal } = controller;
    this.events.onSpeaking(true);
    try {
      const chunks = speechChunks(await textPromise);
      if (signal.aborted || chunks.length === 0) return;
      let next: Promise<SpeechClip> = this.transport.prepare(chunks[0], signal);
      for (let index = 0; index < chunks.length; index += 1) {
        const clip = await next;
        if (signal.aborted) return;
        if (index + 1 < chunks.length) {
          next = this.transport.prepare(chunks[index + 1], signal);
          next.catch(() => {}); // surfaced when awaited
        }
        await clip.play(signal); // stop lands between (or inside) chunks
        if (signal.aborted) return;
      }
    } catch (error) {
      if (!signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
        this.events.onError(error);
      }
    } finally {
      if (this.controller === controller) {
        this.controller = null;
        this.events.onSpeaking(false);
      }
    }
  }

  /** Barge-in: cut playback now. */
  stop() {
    const controller = this.controller;
    if (!controller) return;
    this.controller = null;
    controller.abort(abortError());
    this.transport.stop();
    this.events.onSpeaking(false);
  }
}

/**
 * Pick the engine for Indonesian replies: gateway when the host declares an
 * Indonesian TTS voice, else an id-ID device voice, else null (unavailable).
 */
export async function resolveIndonesianTransport(): Promise<SpeechTransport | null> {
  try {
    const response = await fetch("/api/gw/audio/speak", { cache: "no-store" });
    const data = (await response.json()) as { gatewayLang?: string | null };
    if (data.gatewayLang && /^(id|in)\b/i.test(data.gatewayLang)) return new GatewayTransport();
  } catch {
    // fall through to the device voice
  }
  const voice = await findIndonesianVoice();
  return voice ? new DeviceTransport(voice) : null;
}

/* ------------------------------------------------------------------ */
/* gateway-stream transport: speech overlaps generation                 */
/* ------------------------------------------------------------------ */

/**
 * One streamed reply over the gateway's speak-stream socket, relayed by the
 * app server (browser never dials the gateway):
 *
 *   begin  POST /api/gw/audio/speak-stream            → {id}, then SSE
 *          GET /api/gw/stream/speak/<id>              → start/chunk/end/…
 *   feed   POST /api/gw/audio/speak-stream/<id>/text  → reply deltas
 *          (rangkuman style: the resolved summary as ONE frame; the gateway
 *          cuts sentences itself)
 *   finish POST /api/gw/audio/speak-stream/<id>/done
 *   barge  POST /api/gw/audio/speak-stream/<id>/stop  → server stops synthesis
 *
 * Gateway frames: {"type":"start","sample_rate":N,"channels":1} with the first
 * PCM frame, base64-chunked int16 mono PCM, then end/fallback/error. PCM is
 * scheduled into the shared AudioContext at the announced rate.
 *
 * FAILURE CONTRACT — never die silently: open/SSE/socket failure, a fallback
 * frame or an error frame hands the text NOT yet spoken back to the caller
 * (`onFallback`) for the existing batch transports; a failure before the
 * spoken text is known defers to `onReplyFallback` at finish time (the normal
 * speakReply path re-resolves style).
 */

/** Conservative spoken rate used to estimate how much text the played PCM
 * covered when a stream dies mid-reply; the batch fallback re-speaks from
 * there (slight overlap beats a silent gap). */
const CHARS_PER_SPEECH_SECOND = 13;
/** After `done`, the gateway must deliver end/fallback/error inside this
 * window or the reply continues via the batch path. */
const DONE_TIMEOUT_MS = 30_000;
/** Gap left between scheduled PCM buffers. */
const PCM_SCHEDULING_LEAD_S = 0.06;

export interface GatewayStreamEvents {
  /** Audio is actually playing (first PCM scheduled … drained/stopped). */
  onSpeaking(speaking: boolean): void;
  /** First PCM of THIS reply got scheduled — reply audio actually starts.
   * Distinct from onSpeaking(true): the rangkuman path flips speaking on
   * while it resolves the summary, before any audio exists. Used by the
   * hands-free filler to cut itself. */
  onFirstAudio(): void;
  /**
   * The socket path failed for this reply: batch-speak `remaining` verbatim
   * (style already applied; "" = nothing left to say).
   */
  onFallback(remaining: string): void;
  /**
   * The reply finished but its session had already failed before any spoken
   * text was known: speak the whole reply through the normal speakReply path
   * (style re-resolved).
   */
  onReplyFallback(fullMarkdown: string): void;
}

function sseFrame(raw: Event): Record<string, unknown> | null {
  try {
    return JSON.parse((raw as MessageEvent<string>).data) as Record<string, unknown>;
  } catch {
    return null; // native EventSource events carry no data
  }
}

export class GatewayStreamSpeaker {
  private controller: AbortController | null = null;
  private sessionId: string | null = null;
  private source: EventSource | null = null;
  private stage: "idle" | "opening" | "streaming" | "closing" = "idle";
  private style: VoiceStyle = "rangkuman";
  /** Markdown fed to the socket so far (penuh style). */
  private fed = "";
  /** Best text this reply should have spoken — the batch-fallback source. */
  private intended = "";
  /** State captured at failure, for tail continuation at finish time. */
  private failed = false;
  private fallbackDelivered = false;
  private coveredBase = "";
  /** A deliberate barge-in hit THIS reply: its completion must not speak again. */
  private bargedIn = false;
  private sampleRate = 0;
  private scheduledSeconds = 0;
  private nextAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private speaking = false;
  private finished = false;
  private pendingText: string[] = [];
  private pendingDone = false;
  private doneTimer: number | null = null;
  /** Reply audio muted (hands-free mute button). USER-level, deliberately NOT
   * reset per reply: every reply generated while muted stays silent until the
   * user unmutes. NOT barge-in semantics: the session stays open (no
   * {"stop":true}), the turn keeps running, and deltas fed after unmute are
   * synthesized from the live stream. Text muted away is never replayed. */
  private muted = false;

  constructor(private readonly events: GatewayStreamEvents) {}

  /** True while a reply session exists or its audio is playing. */
  get replyActive(): boolean {
    return this.stage !== "idle" || this.speaking;
  }

  /** Begin a reply (idempotent; lazily opens the relay session). */
  beginReply() {
    if (this.failed || this.bargedIn || this.stage === "closing") this.reset();
    if (this.stage !== "idle") return;
    this.style = getVoiceStyle();
    this.controller = new AbortController();
    this.stage = "opening";
    void this.open();
  }

  /** Feed one incremental reply delta. rangkuman ignores deltas: its summary
   * is resolved at finish time and sent as a single frame. */
  appendDelta(markdown: string) {
    if (this.stage === "idle" || this.finished) return;
    if (this.style !== "penuh") return;
    this.fed += markdown;
    if (!this.failed) this.intended = this.fed;
  }

  /** Mute / unmute reply audio (hands-free mute button). Muting cuts local
   * playback NOW and stops synthesis (no text is posted, no PCM is
   * scheduled) while the session stays alive for the turn; unmuting resumes
   * with whatever comes next — no catch-up of muted-away text. */
  setMuted(muted: boolean) {
    if (this.muted === muted) return;
    this.muted = muted;
    if (muted) {
      this.pendingText = []; // queued-but-unposted text is never synthesized
      this.stopAudio();
      this.setSpeaking(false);
    }
  }

  /** The reply text is complete. Returns true when this speaker handled it
   * (streamed it, continued a delivered fallback, or kept a barged-in reply
   * muted); false when there is nothing to handle and the caller should use
   * the batch speakReply path. */
  finishReply(fullMarkdown: string): boolean {
    if (this.bargedIn) {
      // Explicit barge-in: completion stays silent.
      this.reset();
      return true;
    }
    if (this.failed) {
      // A fallback already handed the covered prefix to the batch path: speak
      // only what the dead session never got to.
      if (this.fallbackDelivered && this.style === "penuh" && fullMarkdown.startsWith(this.coveredBase)) {
        const tail = fullMarkdown.slice(this.coveredBase.length).trim();
        if (tail) this.events.onFallback(tail);
      } else if (!this.fallbackDelivered) {
        this.reset();
        this.events.onReplyFallback(fullMarkdown);
        return true;
      }
      this.reset();
      return true;
    }
    void this.finishStreamed(fullMarkdown);
    return true;
  }

  private async finishStreamed(fullMarkdown: string) {
    if (this.stage === "idle" || this.stage === "closing") this.beginReply(); // reply landed without deltas / previous drain done
    if (this.style === "penuh") {
      const missing = fullMarkdown.startsWith(this.fed) ? fullMarkdown.slice(this.fed.length) : null;
      if (missing === null) {
        // Streamed text diverged from the final reply (pathological): restart
        // cleanly through the batch path instead of speaking the wrong text.
        this.stopAudio();
        this.teardown();
        this.events.onReplyFallback(fullMarkdown);
        return;
      }
      if (missing) this.sendText(missing);
      this.intended = fullMarkdown;
    } else {
      // rangkuman: mute the mic while the summarizer works, exactly like the
      // batch path does, then send the summary as ONE text frame.
      const controller = this.controller;
      if (this.muted) {
        // Muted at completion: the reply ends silently — the summary is never
        // resolved or synthesized, only a clean done closes the session.
        // Unmute applies from the NEXT reply (honest, no replay).
        this.intended = "";
        this.sendDone();
        this.armDoneTimer();
        return;
      }
      this.setSpeaking(true);
      let summary: string;
      try {
        summary = await spokenTextFor(fullMarkdown, "rangkuman", controller?.signal ?? new AbortController().signal);
      } catch {
        return; // aborted (barged in) — say nothing
      }
      if (this.controller !== controller) return; // stopped/reset meanwhile
      this.intended = summary;
      this.sendText(summary);
    }
    this.sendDone();
    this.armDoneTimer();
  }

  /** Barge-in (tap / new send / turn cut): stop audio AND the gateway side.
   * Deliberate — no batch fallback. */
  stop() {
    const id = this.sessionId;
    if (!id && this.stage === "idle") return; // nothing playing or open
    this.bargedIn = true;
    this.finished = true; // racing frames must not trigger a fallback
    this.clearDoneTimer();
    if (id) this.post("stop", undefined, id);
    this.closeSource();
    this.stopAudio();
    this.setSpeaking(false);
    this.reset();
  }

  /* ---------------- internals ---------------- */

  private async open() {
    const controller = this.controller;
    const signal = controller?.signal;
    try {
      const response = await fetch("/api/gw/audio/speak-stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal,
      });
      const data = (await response.json()) as { ok?: boolean; id?: string };
      if (this.controller !== controller) return; // stopped/reset meanwhile
      if (!response.ok || !data.ok || !data.id) throw new Error(`open failed (${response.status})`);
      this.sessionId = data.id;
      this.listen(data.id);
      this.stage = "streaming";
      this.flushPendingText();
    } catch {
      if (this.controller !== controller) return; // superseded, not a failure
      this.fail("sesi speak-stream gagal dibuka");
    }
  }

  private listen(id: string) {
    const source = new EventSource(`/api/gw/stream/speak/${encodeURIComponent(id)}`);
    this.source = source;
    source.addEventListener("start", (raw) => {
      const frame = sseFrame(raw);
      const rate = frame?.sample_rate;
      if (typeof rate === "number" && rate > 0) this.sampleRate = rate;
    });
    source.addEventListener("chunk", (raw) => {
      const audio = sseFrame(raw)?.audio;
      if (typeof audio === "string") this.scheduleChunk(audio);
    });
    source.addEventListener("end", () => this.onTerminal("end"));
    source.addEventListener("fallback", () => this.onTerminal("fallback"));
    source.addEventListener("error", (raw) => {
      const frame = sseFrame(raw);
      if (frame) this.onTerminal("error", typeof frame.message === "string" ? frame.message : "gateway error");
      else {
        this.fail("SSE terputus"); // native EventSource failure
        periksaSesiSetelahPutus(); // sesi Access habis juga tampak seperti ini
      }
    });
    source.addEventListener("closed", () => this.fail("socket gateway menutup"));
  }

  private onTerminal(type: "end" | "fallback" | "error", message?: string) {
    if (this.finished) return;
    if (type === "end") {
      this.finished = true;
      this.clearDoneTimer();
      this.closeSource();
      this.stage = "closing"; // wait for the scheduled buffers to drain
      this.checkDrain();
      return;
    }
    this.fail(type === "fallback" ? "sintesis kalimat tidak menghasilkan audio" : (message ?? "gateway error"));
  }

  private fail(reason: string) {
    if (this.finished) return;
    this.finished = true;
    this.clearDoneTimer();
    this.closeSource();
    this.stopAudio();
    this.setSpeaking(false);
    this.stage = "idle";
    this.sessionId = null; // the session is dead; later stop() must not dial it
    console.debug("[voice-stream] fallback:", reason);
    this.failed = true;
    if (!this.intended) return; // spoken text not known yet → defer to finishReply
    const remaining = this.remainingAfterScheduledAudio(this.intended);
    this.fallbackDelivered = true;
    this.coveredBase = this.intended;
    this.events.onFallback(remaining);
  }

  /** Text past what the already-played PCM plausibly covered. */
  private remainingAfterScheduledAudio(text: string): string {
    if (this.scheduledSeconds <= 0) return text;
    const chars = Math.floor(this.scheduledSeconds * CHARS_PER_SPEECH_SECOND);
    if (chars >= text.length) return "";
    let cut = chars;
    const boundary = /[.!?…\n]/.exec(text.slice(chars, chars + 80));
    if (boundary) cut = chars + boundary.index + 1; // resume at a sentence edge
    return text.slice(cut).trim();
  }

  private scheduleChunk(base64: string) {
    if (this.finished || this.muted) return; // post-failure / muted frames in flight are dropped
    const samples = base64ToInt16(base64);
    if (samples.length === 0) return;
    const ctx = sharedAudioContext();
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    const buffer = pcmBuffer(samples, this.sampleRate, ctx);
    const piece = ctx.createBufferSource();
    piece.buffer = buffer;
    piece.connect(sharedPlaybackInput(ctx)); // duckable output
    const at = Math.max(ctx.currentTime + PCM_SCHEDULING_LEAD_S, this.nextAt);
    piece.start(at);
    this.nextAt = at + buffer.duration;
    this.scheduledSeconds += buffer.duration;
    this.sources.add(piece);
    piece.onended = () => {
      this.sources.delete(piece);
      this.checkDrain();
    };
    if (!this.speaking) {
      console.debug("[voice-timing] first_audio", Date.now());
      this.events.onFirstAudio(); // e.g. the hands-free filler cuts here
    }
    this.setSpeaking(true);
  }

  private checkDrain() {
    if (this.stage === "closing" && this.sources.size === 0) {
      this.setSpeaking(false);
      this.reset();
    }
  }

  private sendText(text: string) {
    // Spoken normalization before anything leaves for the socket — the batch
    // path applies the same via speechChunks; screen text is untouched.
    const spoken = normalizeSpokenText(text);
    if (!spoken) return;
    if (this.stage === "opening") {
      this.pendingText.push(spoken); // flushed once the session id is live
      return;
    }
    this.post("text", { text: spoken });
  }

  /** {"done":true} must never be dropped while the session is still opening. */
  private sendDone() {
    if (this.stage === "opening") {
      this.pendingDone = true;
      return;
    }
    this.post("done");
  }

  private flushPendingText() {
    const pending = this.pendingText;
    this.pendingText = [];
    for (const text of pending) this.post("text", { text });
    if (this.pendingDone) {
      this.pendingDone = false;
      this.post("done");
    }
  }

  private post(path: "text" | "done" | "stop", body?: { text?: string }, id = this.sessionId) {
    if (!id) return;
    void fetch(`/api/gw/audio/speak-stream/${encodeURIComponent(id)}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: this.controller?.signal,
    }).catch(() => {
      // Failures surface as SSE terminal frames; the done timer covers silence.
    });
  }

  private armDoneTimer() {
    this.clearDoneTimer();
    this.doneTimer = window.setTimeout(() => {
      this.doneTimer = null;
      this.fail("gateway tidak mengirim frame akhir");
    }, DONE_TIMEOUT_MS);
  }

  private clearDoneTimer() {
    if (this.doneTimer !== null) {
      window.clearTimeout(this.doneTimer);
      this.doneTimer = null;
    }
  }

  private closeSource() {
    this.source?.close();
    this.source = null;
  }

  private stopAudio() {
    for (const piece of this.sources) {
      try {
        piece.stop();
      } catch {
        // Never started or already ended.
      }
    }
    this.sources.clear();
    this.nextAt = 0;
  }

  private setSpeaking(speaking: boolean) {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.events.onSpeaking(speaking);
  }

  /** Wipe per-reply state so the next beginReply starts fresh. */
  private reset() {
    this.teardown();
    this.fed = "";
    this.intended = "";
    this.failed = false;
    this.fallbackDelivered = false;
    this.coveredBase = "";
    this.bargedIn = false;
    this.style = "rangkuman";
  }

  private teardown() {
    this.clearDoneTimer();
    this.closeSource();
    this.stopAudio();
    this.pendingText = [];
    this.pendingDone = false;
    this.sessionId = null;
    this.sampleRate = 0;
    this.scheduledSeconds = 0;
    this.controller = null;
    this.finished = false;
    this.stage = "idle";
    this.setSpeaking(false);
  }
}
