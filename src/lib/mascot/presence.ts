/**
 * Where/how the mascot appears outside the composer — pure, so the rules are
 * testable: the empty-session greeting and the hands-free (immersive voice)
 * companion.
 */
import type { HandsFreePhase } from "@/components/chat/use-hands-free";
import type { MascotState } from "@/lib/mascot/engine";

export interface GreetingInputs {
  /** Transcript rows (an optimistic user bubble counts → hides on send). */
  messages: number;
  streaming: boolean;
  liveTurn: boolean;
  /** Approval + clarify prompts on the timeline. */
  prompts: number;
  /** Gateway-queued + offline-queued items. */
  queued: number;
  /** Hands-free live: its companion cat takes over (never two greeters). */
  handsFree: boolean;
}

/** The centered greeting replaces the empty-timeline state only. */
export function shouldShowGreeting(i: GreetingInputs): boolean {
  return i.messages === 0 && !i.streaming && !i.liveTurn && i.prompts === 0 && i.queued === 0 && !i.handsFree;
}

/** Waves until the user starts typing, then sits attentively. */
export function greetingState(typing: boolean): MascotState {
  return typing ? "duduk" : "sapa";
}

/**
 * Hands-free companion: the voice-loop phase drives the pose; meaningful chat
 * signals still win where they carry more information (error always; tanya /
 * kerja while the agent works).
 */
export function voiceMascotState(phase: HandsFreePhase, chat: MascotState): MascotState {
  if (phase === "off") return chat;
  if (chat === "error") return "error";
  switch (phase) {
    case "starting":
    case "calibrating":
      return "sapa"; // brief hello while the mic warms up
    case "speaking":
      return "bicara";
    case "recording":
      return "dengar";
    case "transcribing":
      return "pikir";
    case "thinking":
      return chat === "kerja" || chat === "tanya" ? chat : "pikir";
    case "paused":
      return "tidur";
    case "listening":
      // Mic is open: never look asleep while actually listening.
      return chat === "tidur" ? "duduk" : chat;
  }
}
