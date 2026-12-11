/**
 * Instant filler for hands-free: "Sebentar ya, saya proses dulu..."
 *
 * While a turn is generating and no reply audio has started, hands-free is
 * dead air (VAD is off). TurnFiller plays the filler through its OWN
 * speak-stream path — deliberately NOT through ReplySpeaker /
 * GatewayStreamSpeaker: the filler has no reply semantics, keeps no fallback
 * state and never touches the reply `speaking` state, so the §9 fallback
 * contract (docs/voice-immersive.md) is untouched.
 *
 *   - at most ONE filler per turn (one-shot timer per arm);
 *   - cut the instant reply audio starts (cancel from onFirstAudio, batch
 *     onSpeaking, barge-in stop, or hands-free exit);
 *   - never triggers VAD/auto-send: hands-free disables the mic track while
 *     thinking, and the filler only connects into the shared AudioContext
 *     destination — no capture node listens to that graph.
 *
 * PCM cache: text → AudioBuffer, in-memory for instant repeats. primeFiller()
 * pre-synthesizes when hands-free turns ON (fire-and-forget) — the relay
 * synthesizes fine with nobody scheduling the PCM (buffering without play IS
 * possible, frames are just collected), so the first slow turn can already
 * hit a warm buffer. Failure stays silent: the cache then simply fills after
 * the first real use (cache-after-first-use fallback).
 */
import { base64ToInt16, pcmBuffer, sharedPlaybackInput, sharedStreamContext } from "@/lib/voice/speech";

export const FILLER_TEXT = "Sebentar ya, saya proses dulu...";

/** Silence budget after the submit before the filler may speak. */
const FILLER_DELAY_MS = 2500;
/** A synthesis attempt is abandoned after this (terminal frames normally
 * arrive much sooner; the relay's own post-done grace is 5 s). */
const SYNTH_TIMEOUT_MS = 30_000;
/** Gap left between scheduled PCM buffers. */
const PCM_LEAD_S = 0.03;

/** text → AudioBuffer, cached for the page lifetime. */
const buffers = new Map<string, AudioBuffer>();
const inFlight = new Map<string, Promise<AudioBuffer | null>>();

const playing = new Set<AudioBufferSourceNode>();
let nextAt = 0;

function parseFrame(raw: Event): Record<string, unknown> | null {
  try {
    return JSON.parse((raw as MessageEvent<string>).data) as Record<string, unknown>;
  } catch {
    return null; // native EventSource events carry no data
  }
}

function playBuffer(buffer: AudioBuffer) {
  const ctx = sharedStreamContext();
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  const piece = ctx.createBufferSource();
  piece.buffer = buffer;
  piece.connect(sharedPlaybackInput(ctx)); // duckable output (voice barge-in)
  const at = Math.max(ctx.currentTime + PCM_LEAD_S, nextAt);
  piece.start(at);
  nextAt = at + buffer.duration;
  playing.add(piece);
  piece.onended = () => {
    playing.delete(piece);
  };
}

/** Cut filler playback at once. A pending synthesis attempt keeps running so
 * the cache still warms for the next turn. */
function stopFillerAudio() {
  nextAt = 0;
  for (const piece of playing) {
    try {
      piece.stop();
    } catch {
      // Never started or already ended.
    }
  }
  playing.clear();
}

function post(path: "text" | "done", id: string, body: Record<string, unknown> = {}) {
  void fetch(`/api/gw/audio/speak-stream/${encodeURIComponent(id)}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {}); // failures surface as SSE terminal frames → silence
}

/** One speak-stream session: collect the PCM frames, cache the whole buffer
 * on a clean `end`, and — when `play` — schedule every frame as it arrives.
 * Any failure resolves null (the filler stays silent; the relay tears the
 * session down when the SSE closes, so nothing leaks). */
async function synthSession(text: string, play: boolean): Promise<AudioBuffer | null> {
  // Holder object: the EventSource is created inside a callback, and TS
  // narrows a plain `let` to `never` at the cleanup site.
  const sink: { source: EventSource | null } = { source: null };
  let timeout: number | null = null;
  try {
    const open = await fetch("/api/gw/audio/speak-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = (await open.json()) as { ok?: boolean; id?: string };
    if (!open.ok || !data.ok || !data.id) return null;
    const id: string = data.id;
    let rate = 0;
    let ended = false;
    const parts: Int16Array[] = [];
    const finished = new Promise<void>((resolve) => {
      sink.source = new EventSource(`/api/gw/stream/speak/${encodeURIComponent(id)}`);
      sink.source.addEventListener("start", (raw) => {
        const value = parseFrame(raw)?.sample_rate;
        if (typeof value === "number" && value > 0) rate = value;
      });
      sink.source.addEventListener("chunk", (raw) => {
        const audio = parseFrame(raw)?.audio;
        if (typeof audio !== "string") return;
        const samples = base64ToInt16(audio);
        if (samples.length === 0) return;
        parts.push(samples);
        if (play) playBuffer(pcmBuffer(samples, rate, sharedStreamContext()));
      });
      sink.source.addEventListener("end", () => {
        ended = true;
        resolve();
      });
      for (const type of ["fallback", "error", "closed"]) {
        sink.source.addEventListener(type, () => resolve());
      }
    });
    post("text", id, { text });
    post("done", id);
    await Promise.race([
      finished,
      new Promise<void>((resolve) => {
        timeout = window.setTimeout(resolve, SYNTH_TIMEOUT_MS);
      }),
    ]);
    // Cache only a complete, clean synthesis: a fallback mid-sentence would
    // otherwise poison every later turn with a truncated filler.
    if (!ended || parts.length === 0) return null;
    const ctx = sharedStreamContext();
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const whole = ctx.createBuffer(1, total, rate || ctx.sampleRate);
    const channel = whole.getChannelData(0);
    let offset = 0;
    for (const part of parts) {
      for (let index = 0; index < part.length; index += 1) channel[offset + index] = part[index] / 32768;
      offset += part.length;
    }
    buffers.set(text, whole);
    return whole;
  } catch {
    return null; // filler never surfaces errors
  } finally {
    if (timeout !== null) window.clearTimeout(timeout);
    sink.source?.close(); // relay side: SSE close = {"stop":true} + teardown
  }
}

async function synthesize(text: string, play: boolean): Promise<AudioBuffer | null> {
  const cached = buffers.get(text);
  if (cached) {
    if (play) playBuffer(cached);
    return cached;
  }
  // A prime and a play can race: share one session instead of synthesizing twice.
  const running = inFlight.get(text);
  if (running) {
    const buffer = await running;
    if (buffer && play) playBuffer(buffer);
    return buffer;
  }
  const job = synthSession(text, play);
  inFlight.set(text, job);
  try {
    return await job;
  } finally {
    inFlight.delete(text);
  }
}

/** One-shot per-turn filler scheduler (hands-free). */
export class TurnFiller {
  private timer: number | null = null;

  /** A hands-free turn was submitted: after FILLER_DELAY_MS still without
   * reply audio, the filler plays — once. Re-arming for the next turn
   * supersedes whatever was pending and cuts leftover audio. */
  arm() {
    this.cancel();
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void synthesize(FILLER_TEXT, true);
    }, FILLER_DELAY_MS);
  }

  /** Reply first_audio / barge-in / hands-free exit: the filler stops here. */
  cancel() {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    stopFillerAudio();
  }
}

/** Page-lifetime controller (hands-free is a per-page mode). */
export const handsFreeFiller = new TurnFiller();

/** Fire-and-forget pre-synthesis (hands-free ON): warm the PCM cache without
 * playing. Failure stays silent — the cache fills after the first real use. */
export function primeFillerAudio() {
  void synthesize(FILLER_TEXT, false);
}
