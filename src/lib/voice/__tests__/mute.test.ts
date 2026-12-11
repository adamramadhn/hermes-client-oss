import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GatewayStreamSpeaker, type GatewayStreamEvents } from "@/lib/voice/speech";

/**
 * Mute semantics of the streamed reply (hands-free mute button): muted audio
 * is dropped WITHOUT synthesis, the session never gets barge-in treatment,
 * and the flag survives reply boundaries (user-level, reset by the caller on
 * hands-free exit). Web Audio playback itself cannot run in this environment
 * — the observable surface here is the event/fetch contract.
 */

interface Recorder extends GatewayStreamEvents {
  speaking: boolean[];
  firstAudio: number;
  fallbacks: string[];
  replyFallbacks: string[];
}

function recorder(): Recorder & GatewayStreamEvents {
  const rec = { speaking: [] as boolean[], firstAudio: 0, fallbacks: [] as string[], replyFallbacks: [] as string[] };
  return {
    ...rec,
    get speaking() {
      return rec.speaking;
    },
    onSpeaking: (speaking: boolean) => rec.speaking.push(speaking),
    onFirstAudio: () => {
      rec.firstAudio += 1;
    },
    onFallback: (remaining: string) => rec.fallbacks.push(remaining),
    onReplyFallback: (full: string) => rec.replyFallbacks.push(full),
  } as GatewayStreamEvents & Recorder;
}

/** Reaching one private field/method is fine in tests; `any` is not. */
type Internals = {
  muted: boolean;
  intended: string;
  scheduleChunk(base64: string): void;
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("GatewayStreamSpeaker mute", () => {
  let calls: string[] = [];

  beforeEach(() => {
    calls = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url.replace("http://localhost", ""));
      if (url.endsWith("/speak-stream")) {
        return { ok: true, json: async () => ({ ok: true, id: "s1" }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("EventSource", class FakeEventSource { addEventListener() {} close() {} });
    // armDoneTimer uses window.setTimeout; getVoiceStyle needs no localStorage
    // (throws → default "rangkuman", which is what these tests exercise).
    vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists across beginReply (user-level, not per-reply state)", async () => {
    const speaker = new GatewayStreamSpeaker(recorder());
    speaker.setMuted(true);
    speaker.beginReply();
    await flush();
    expect((speaker as unknown as Internals).muted).toBe(true);
    speaker.setMuted(false);
    expect((speaker as unknown as Internals).muted).toBe(false);
  });

  it("drops PCM chunks while muted: no playback events at all", () => {
    const rec = recorder();
    const speaker = new GatewayStreamSpeaker(rec);
    speaker.setMuted(true);
    (speaker as unknown as Internals).scheduleChunk("AAAA"); // valid int16 frame
    expect(rec.speaking).toEqual([]);
    expect(rec.firstAudio).toBe(0);
    expect((speaker as unknown as Internals).muted).toBe(true);
  });

  it("a reply completing while muted is closed WITHOUT synthesis: done frame only", async () => {
    const rec = recorder();
    const speaker = new GatewayStreamSpeaker(rec);
    speaker.setMuted(true);
    speaker.beginReply();
    await flush(); // session s1 is live (stage: streaming)
    expect(speaker.finishReply("Halo, ini balasan singkat.")).toBe(true);
    await flush();
    expect(calls.some((url) => url.endsWith("/text"))).toBe(false); // never synthesized
    expect(calls.some((url) => url.endsWith("/done"))).toBe(true); // clean close
    expect(rec.speaking).toEqual([]); // mic never held for this reply
    expect((speaker as unknown as Internals).intended).toBe(""); // no replay source
    expect(rec.replyFallbacks).toEqual([]);
  });

  it("the same reply unmuted DOES synthesize: text frame + speaking claim", async () => {
    const rec = recorder();
    const speaker = new GatewayStreamSpeaker(rec);
    speaker.beginReply();
    await flush();
    expect(speaker.finishReply("Halo, ini balasan singkat.")).toBe(true);
    await flush();
    expect(calls.some((url) => url.endsWith("/text"))).toBe(true);
    expect(calls.some((url) => url.endsWith("/done"))).toBe(true);
    expect(rec.speaking).toEqual([true]); // mic held while the summary resolves
  });

  it("setMuted is a no-op toggle at the same value", () => {
    const rec = recorder();
    const speaker = new GatewayStreamSpeaker(rec);
    speaker.setMuted(true);
    speaker.setMuted(true);
    speaker.setMuted(false);
    speaker.setMuted(false);
    expect((speaker as unknown as Internals).muted).toBe(false);
    expect(rec.speaking).toEqual([]);
  });
});
