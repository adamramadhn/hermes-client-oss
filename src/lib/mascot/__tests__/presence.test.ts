import { describe, expect, it } from "vitest";

import { POSES } from "@/lib/mascot/data";
import { frameFor, parse } from "@/lib/mascot/engine";
import { greetingState, shouldShowGreeting, voiceMascotState, type GreetingInputs } from "@/lib/mascot/presence";

const empty: GreetingInputs = { messages: 0, streaming: false, liveTurn: false, prompts: 0, queued: 0, handsFree: false };

describe("shouldShowGreeting", () => {
  it("shows on a truly empty session", () => {
    expect(shouldShowGreeting(empty)).toBe(true);
  });
  it("hides as soon as anything lands on the timeline", () => {
    expect(shouldShowGreeting({ ...empty, messages: 1 })).toBe(false);
    expect(shouldShowGreeting({ ...empty, streaming: true })).toBe(false);
    expect(shouldShowGreeting({ ...empty, liveTurn: true })).toBe(false);
    expect(shouldShowGreeting({ ...empty, prompts: 1 })).toBe(false);
    expect(shouldShowGreeting({ ...empty, queued: 1 })).toBe(false);
  });
  it("yields to the hands-free companion", () => {
    expect(shouldShowGreeting({ ...empty, handsFree: true })).toBe(false);
  });
});

describe("greetingState", () => {
  it("waves until typing, then sits", () => {
    expect(greetingState(false)).toBe("sapa");
    expect(greetingState(true)).toBe("duduk");
  });
});

describe("voiceMascotState", () => {
  it("passes the chat state through when hands-free is off", () => {
    expect(voiceMascotState("off", "tidur")).toBe("tidur");
    expect(voiceMascotState("off", "sukses")).toBe("sukses");
  });
  it("maps the voice loop", () => {
    expect(voiceMascotState("starting", "duduk")).toBe("sapa");
    expect(voiceMascotState("calibrating", "duduk")).toBe("sapa");
    expect(voiceMascotState("recording", "duduk")).toBe("dengar");
    expect(voiceMascotState("transcribing", "duduk")).toBe("pikir");
    expect(voiceMascotState("thinking", "pikir")).toBe("pikir");
    expect(voiceMascotState("speaking", "pikir")).toBe("bicara");
    expect(voiceMascotState("paused", "duduk")).toBe("tidur");
  });
  it("keeps meaningful chat signals", () => {
    expect(voiceMascotState("speaking", "error")).toBe("error");
    expect(voiceMascotState("thinking", "kerja")).toBe("kerja");
    expect(voiceMascotState("thinking", "tanya")).toBe("tanya");
    expect(voiceMascotState("listening", "sukses")).toBe("sukses");
  });
  it("never sleeps while the mic listens", () => {
    expect(voiceMascotState("listening", "tidur")).toBe("duduk");
  });
});

describe("derived poses", () => {
  it("reduced-motion frame of sapa keeps the paw raised (raw pose)", () => {
    expect(frameFor("sapa", 0)).toEqual(parse(POSES.sapa));
    expect(POSES.sapa[6].slice(15)).toBe("KWNWK");
  });
  it("sapa beckons: paw rises 1px and the mouth opens on wave frames", () => {
    const up = frameFor("sapa", 2);
    expect(up[3].slice(16, 19).join("")).toBe("KKK");
    expect(up[7][15]).toBe("B"); // head pixel restored under the raised paw
    expect(up[11].slice(8, 10).join("")).toBe("RR");
    expect(frameFor("sapa", 10)).toEqual(parse(POSES.sapa)); // rest phase
  });
  it("bicara opens the mouth; dengar radiates ticks beside the head", () => {
    expect(frameFor("bicara", 0)[11].slice(8, 10).join("")).toBe("RR");
    expect(frameFor("bicara", 1)[11].slice(8, 10).join("")).toBe("KK");
    expect(frameFor("dengar", 0)[5][17]).toBe(".");
    expect(frameFor("dengar", 2)[5][17]).toBe("Y");
    expect(frameFor("dengar", 2)[4][19]).toBe("Y");
  });
});
