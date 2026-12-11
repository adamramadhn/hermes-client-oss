"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { loadDraft, saveDraft } from "@/lib/drafts";
import { ArrowUp, AudioLines, Check, Hand, ImagePlus, Loader2, Mic, Paperclip, ShieldCheck, Square, Volume2, VolumeX, X } from "lucide-react";

import {
  SlashPalette,
  filterSlashCommands,
  parseSlashInput,
  type SlashCommand,
  type SlashCommandId,
} from "@/components/chat/slash-palette";
import { formatClock, useVoiceRecorder } from "@/components/chat/use-voice-recorder";
import { HANDS_FREE_LABEL, type HandsFreePhase } from "@/components/chat/use-hands-free";
import { ImageLightbox } from "@/components/chat/image-lightbox";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePrivacySettings } from "@/lib/voice/privacy";
import { ATTACHMENT_ACCEPT, dragHasFiles, splitAcceptedFiles } from "@/lib/attachment-accept";
import { cn } from "cn";

const MAX_HEIGHT = 122; // ~5 rows at 22px line-height + padding
/** Long-press threshold for steer + the movement slop that cancels it. */
const STEER_HOLD_MS = 500;
const STEER_SLOP_PX = 10;

/**
 * True when the PRIMARY pointer is coarse (finger) — phones and tablets.
 * Virtual keyboards steal Enter with preventDefault (no newline), so on
 * touch, Enter must insert a newline and sending stays button-only.
 * Starts `null` (unknown): until the media query resolves we never intercept,
 * so a touch device's very first Enter still makes a newline.
 */
function useTouchPrimary(): boolean | null {
  const [touchPrimary, setTouchPrimary] = useState<boolean | null>(null);
  useEffect(() => {
    const mql = window.matchMedia("(pointer: coarse)");
    const update = () => setTouchPrimary(mql.matches);
    update();
    // Older Safari: addListener/removeListener instead of *EventListener.
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
    } else if (typeof mql.addListener === "function") {
      mql.addListener(update);
    }
    return () => {
      if (typeof mql.removeEventListener === "function") {
        mql.removeEventListener("change", update);
      } else if (typeof mql.removeListener === "function") {
        mql.removeListener(update);
      }
    };
  }, []);
  return touchPrimary;
}

/** One picked file in the composer tray (upload owned by the parent). */
export interface ComposerAttachment {
  id: string;
  previewUrl: string;
  name: string;
  status: "uploading" | "ready" | "error";
}

const ACCEPT = ATTACHMENT_ACCEPT;

export interface ComposerProps {
  /** Decorative element left of the input (the mascot). Never grows the row. */
  leading?: React.ReactNode;
  /** Decorative element at the right end of the hands-free chip row (the
      voice companion mascot). Rendered only while that row exists. */
  handsFreeAside?: React.ReactNode;
  /** Fires when the input flips between empty and non-empty (typed or a
      restored draft) — lets the parent react to "user is typing". */
  onDraftPresenceChange?: (hasText: boolean) => void;
  /** Attachments tray; omit (with onPickFiles) to keep the paperclip inert. */
  attachments?: ComposerAttachment[];
  onPickFiles?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  /** Attachment notices (e.g. a dropped file of an unsupported format). */
  onAttachNotice?: (message: string) => void;
  onSend: (text: string) => void;
  /** Queue instead of send (offline mode). */
  onQueue: (text: string) => void;
  onStop: () => void;
  /** Long-press on the primary while a turn runs = steer (typed text is sent
      straight to the running turn). Works on touch AND mouse, on any button
      shape, as long as there is text — a short release stays a normal tap. */
  onSteer: (text: string) => void;
  streaming: boolean;
  offline: boolean;
  /** Voice notices (permission, errors) — omit to keep the mic inert. */
  onVoiceNotice?: (message: string) => void;
  /** Recording started (barge-in: stop reply playback). */
  onRecordStart?: () => void;
  /** Spoken-replies toggle; omit to hide it. */
  speech?: { enabled: boolean; busy?: boolean; onToggle: () => void };
  /** A reply is being read aloud: the stop button stops it. */
  speaking?: boolean;
  /** Hands-free loop: the PRIMARY button is its entry (voice mode) when the
      input is empty and its stop when live; the chip shows the phase. */
  handsFree?: { phase: HandsFreePhase; onToggle: () => void; onExit: () => void };
  /** Reply-audio mute, contextual: rendered inline ONLY while hands-free is
      live (it is not a permanent secondary). The primary stop/exit stays. */
  mute?: { muted: boolean; onToggle: () => void };
  /** Persist unsent text under this key (e.g. the session id). */
  draftKey?: string;
  /**
   * Slash-command palette ("/" at position 0 opens a non-persistent menu).
   * Omit to disable. Selection never submits — the parent opens the matching
   * surface (picker / dialog / session create); nothing reaches the gateway
   * as a chat message.
   */
  slash?: { onCommand: (id: SlashCommandId, arg?: string) => void };
}

export function Composer({
  leading,
  handsFreeAside,
  onDraftPresenceChange,
  onSend,
  onQueue,
  onStop,
  onSteer,
  streaming,
  offline,
  attachments = [],
  onPickFiles,
  onRemoveAttachment,
  onAttachNotice,
  onVoiceNotice,
  onRecordStart,
  speech,
  speaking = false,
  handsFree,
  mute,
  draftKey,
  slash,
}: ComposerProps) {
  const handsFreeOn = !!handsFree && handsFree.phase !== "off";
  // Text is owned by the draft key it was typed under, so switching sessions
  // never saves one session's draft under another's key.
  const [draft, setDraft] = useState<{ key: string | null; text: string }>({ key: null, text: "" });
  const value = draft.text;
  const setValue = useCallback(
    (next: string | ((prev: string) => string)) =>
      setDraft((prev) => ({ ...prev, text: typeof next === "function" ? next(prev.text) : next })),
    []
  );
  useEffect(() => {
    setDraft({ key: draftKey ?? null, text: draftKey ? loadDraft(draftKey) : "" });
    // Palette surfaces belong to the text they were opened under — a session
    // switch must not carry the help card or a dismissal into the next draft.
    setSlashHelpOpen(false);
    setSlashDismissed(null);
  }, [draftKey]);
  useEffect(() => {
    if (draft.key) saveDraft(draft.key, draft.text);
  }, [draft]);
  const hasText = value.trim().length > 0;
  const draftPresenceCb = useRef(onDraftPresenceChange);
  useEffect(() => {
    draftPresenceCb.current = onDraftPresenceChange;
  }, [onDraftPresenceChange]);
  useEffect(() => {
    draftPresenceCb.current?.(hasText);
  }, [hasText]);
  const [focusEnd, setFocusEnd] = useState(0);
  const { mode: privacyMode, stored: privacyStored } = usePrivacySettings();
  const touchPrimary = useTouchPrimary();
  const drop = useFileDropZone({ onPickFiles, onAttachNotice });
  // Transcript is appended (never clobbers typed text) for review — no auto-send.
  const insertTranscript = useCallback((text: string) => {
    setValue((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${text}` : text));
    setFocusEnd((n) => n + 1);
  }, [setValue]);
  const noticeVoice = useCallback((message: string) => onVoiceNotice?.(message), [onVoiceNotice]);
  const recorder = useVoiceRecorder({
    onTranscript: insertTranscript,
    onNotice: noticeVoice,
    onStart: onRecordStart,
    offline,
    privacy: { mode: privacyMode, model: privacyStored.model },
  });
  const voiceActive = recorder.state !== "idle";
  const fileRef = useRef<HTMLInputElement>(null);
  // Attachment viewer — tracked by id so a removal never shows the wrong image.
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewingIndex = viewingId === null ? null : attachments.findIndex((a) => a.id === viewingId);
  const uploading = attachments.some((a) => a.status === "uploading");
  const readyCount = attachments.filter((a) => a.status === "ready").length;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const holdTimer = useRef<number | null>(null);
  const holdStart = useRef({ x: 0, y: 0 });
  // True once the hold threshold fired; the following click (pointerup →
  // click) is swallowed so steer and tap-action never double-submit.
  const holdFired = useRef(false);

  /* ---------------- Slash command palette ----------------
     Opens while the text begins with "/" (position 0), filters as the user
     types, closes when the leading slash is gone. State lives here so the
     textarea keydown drives it without focus tricks. Keyboard (ArrowUp/Down,
     Enter, Esc) only engages on a known FINE pointer — on touch the palette
     is tap-only and Enter stays a newline, exactly like without the palette. */
  const parsedSlash = useMemo(() => parseSlashInput(value), [value]);
  const slashMatches = useMemo(
    () => (parsedSlash.active ? filterSlashCommands(parsedSlash.query) : []),
    [parsedSlash.active, parsedSlash.query]
  );
  // Dismissal is keyed to the query: Esc closes the menu, but editing the text
  // re-opens it; losing the leading "/" resets the dismissal entirely.
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashHelpOpen, setSlashHelpOpen] = useState(false);
  const slashListId = "composer-slash-list";
  const paletteOpen =
    !!slash &&
    parsedSlash.active &&
    !voiceActive &&
    slashDismissed !== parsedSlash.query;
  const safeSlashIndex =
    slashMatches.length > 0 ? Math.min(slashActiveIndex, slashMatches.length - 1) : 0;
  useEffect(() => {
    setSlashActiveIndex(0);
  }, [parsedSlash.query, paletteOpen]);
  useEffect(() => {
    if (!parsedSlash.active) setSlashDismissed(null);
  }, [parsedSlash.active]);

  const selectSlashCommand = (command: SlashCommand) => {
    setSlashHelpOpen(false);
    setSlashDismissed(null);
    setSlashActiveIndex(0);
    // Cleared BEFORE the parent reacts: a desktop Enter can never submit the
    // command text to the gateway, and the menu closes with the leading "/".
    setValue("");
    if (command.id === "help") {
      setSlashHelpOpen(true);
      return;
    }
    slash?.onCommand(command.id, parsedSlash.arg?.trim() || undefined);
  };

  // Autosize up to ~5 rows.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  useEffect(() => {
    return () => {
      if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    };
  }, []);

  // After a transcript lands: focus the textarea with the caret at the end.
  useEffect(() => {
    if (focusEnd === 0) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusEnd]);

  const submit = () => {
    const text = value.trim();
    if (uploading || voiceActive || (!text && readyCount === 0)) return;
    // Send button on an exact slash command = select it. A command must NEVER
    // reach the gateway (or the offline queue) as chat text — the palette
    // surfaces are non-persistent by contract.
    if (slash && text.startsWith("/")) {
      const typed = parseSlashInput(text);
      const query = typed.query.trim().toLowerCase();
      const match = filterSlashCommands(typed.query).find(
        (command) => command.label.slice(1).toLowerCase() === query
      );
      if (match) {
        selectSlashCommand(match);
        return;
      }
    }
    if (offline) {
      onQueue(text);
    } else {
      onSend(text);
    }
    setValue("");
  };

  const clearHold = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  /** Steer is only possible with typed text while a turn is running. */
  const steerEligible = streaming && !!value.trim() && !voiceActive;

  const startHold = (event: React.PointerEvent) => {
    if (!steerEligible) return;
    holdFired.current = false;
    holdStart.current = { x: event.clientX, y: event.clientY };
    clearHold();
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      holdFired.current = true;
      // Haptic tick where supported (Android; iOS Safari ignores it).
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(10);
      onSteer(value.trim());
      setValue("");
    }, STEER_HOLD_MS);
  };

  /** Finger/mouse drift beyond the slop cancels the hold (a move, not a press). */
  const moveHold = (event: React.PointerEvent) => {
    if (holdTimer.current === null) return;
    const dx = event.clientX - holdStart.current.x;
    const dy = event.clientY - holdStart.current.y;
    if (dx * dx + dy * dy > STEER_SLOP_PX * STEER_SLOP_PX) clearHold();
  };

  const endHold = () => clearHold();

  const canSend = !uploading && !voiceActive && (value.trim().length > 0 || readyCount > 0);

  /* ---------------- Adaptive primary button ----------------
     One morphing button (Claude-mobile pattern): voice mode (AudioLines)
     when the input is empty, send (ArrowUp) when there's text/attachments,
     stop while streaming/TTS, and exit while the hands-free loop is live.
     Icons crossfade ~150ms; the circle's fill follows via transition-colors.
     Voice entry reuses the SAME hands-free pipeline (toggle → soft-pause
     privacy → start) — no second voice pipeline. A restored non-empty draft
     lands in send mode with zero extra logic (mode derives from `value`). */
  type PrimaryMode = "send" | "voice" | "stop" | "stop-hf";
  const voiceEligible = !!handsFree && !!onVoiceNotice && !uploading && !voiceActive;
  const primaryMode: PrimaryMode = voiceActive
    ? "send" // plain voice-note recording: keep the existing disabled-send visual
    : handsFreeOn
      ? "stop-hf"
      : canSend
        // Text/attachments present wins over the running turn: tap = queue
        // behind the turn (gateway-side), long-press = steer.
        ? "send"
        : streaming || speaking
          ? "stop"
          : voiceEligible
            ? "voice"
            : "send"; // no voice pipeline (mock): current disabled-send
  const primaryDisabled = primaryMode === "send" && !canSend;
  const primaryLabel =
    primaryMode === "voice" ? "Bicara" : primaryMode === "send" ? "Kirim" : "Berhenti";
  const primaryTooltip =
    primaryMode === "voice"
      ? "Bicara langsung — auto kirim"
      : primaryMode === "stop-hf"
        ? steerEligible
          ? "Berhenti mode bicara · tekan lama = steer"
          : "Berhenti mode bicara"
        : primaryMode === "stop"
          ? streaming
            ? "Stop"
            : "Hentikan suara"
          : steerEligible
            ? "Kirim · tekan lama untuk steer"
            : "Kirim";
  const onPrimaryClick = () => {
    // The click right after a fired long-press is the pointerup artifact —
    // the steer already went out; swallow it so steer+tap never double-submit.
    if (holdFired.current) {
      holdFired.current = false;
      return;
    }
    if (primaryMode === "voice") {
      handsFree?.onToggle(); // start path only — mode "voice" implies hands-free is off
      return;
    }
    if (primaryMode === "stop-hf") {
      clearHold();
      handsFree?.onExit();
      return;
    }
    if (primaryMode === "stop") {
      clearHold();
      onStop();
      return;
    }
    submit();
  };

  return (
    <div className="flex w-full flex-col gap-2">
      {handsFree && handsFreeOn && (
        <div className="flex items-center gap-1.5 self-stretch">
          <HandsFreeChip phase={handsFree.phase} onExit={handsFree.onExit} />
          {/* Reply-audio mute: lives on the hands-free chip row — contextual
              (exists only while the mode is live), leaves the composer bar's
              360px budget untouched (textarea stays >50% of the bar). The
              primary stop/exit button above is NOT replaced by this. */}
          {mute && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={mute.muted ? "Bunyikan suara" : "Bisukan suara"}
                  aria-pressed={mute.muted}
                  onClick={mute.onToggle}
                  className="shrink-0 rounded-full"
                >
                  {mute.muted ? (
                    <VolumeX className="text-accent-ink" />
                  ) : (
                    <Volume2 className="text-text-secondary" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {mute.muted ? "Suara dibisukan — ketuk untuk membunyikan" : "Bisukan suara balasan"}
              </TooltipContent>
            </Tooltip>
          )}
          {handsFreeAside && (
            <span aria-hidden className="ml-auto flex shrink-0 items-center">
              {handsFreeAside}
            </span>
          )}
        </div>
      )}
      {attachments.length > 0 && (
        <ul aria-label="Attachments" className="flex flex-wrap gap-2 pl-1">
          {attachments.map((item) => (
            <li key={item.id} className="relative size-16">
              {/* Tap = view full-size in-app; the ✕ below is a sibling, so
                  removing never opens the viewer. */}
              <button
                type="button"
                aria-label={`Lihat ${item.name}`}
                onClick={() => setViewingId(item.id)}
                data-pixel="square"
                className="block size-16 cursor-zoom-in rounded-[10px]"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- local object URL */}
                <img
                  src={item.previewUrl}
                  alt={item.name}
                  draggable={false}
                  data-pixel="square"
                  className={cn(
                    "size-16 rounded-[10px] border object-cover",
                    item.status === "error" ? "border-status-error opacity-60" : "border-border-strong"
                  )}
                />
              </button>
              {item.status === "uploading" && (
                <span data-pixel="square" className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[10px] bg-canvas/60">
                  <Loader2 className="size-4 animate-spin text-text-primary" aria-label="Uploading" />
                </span>
              )}
              {onRemoveAttachment && (
                <button
                  type="button"
                  aria-label={`Hapus ${item.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveAttachment(item.id);
                  }}
                  className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border-strong bg-surface-3 text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3" aria-hidden />
                </button>
              )}
            </li>
          ))}
          <ImageLightbox
            images={attachments.map((a) => ({ src: a.previewUrl, name: a.name }))}
            index={viewingIndex}
            onIndexChange={(next) => setViewingId(next === null ? null : (attachments[next]?.id ?? null))}
          />
        </ul>
      )}
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) onPickFiles?.(files);
        }}
      />
      <div className="relative">
        <SlashPalette
          open={paletteOpen}
          items={slashMatches}
          activeIndex={safeSlashIndex}
          helpOpen={slashHelpOpen}
          keyboard={touchPrimary === false}
          listId={slashListId}
          onSelect={selectSlashCommand}
          onHelpClose={() => setSlashHelpOpen(false)}
        />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        {...drop.handlers}
        data-pixel="frame"
        data-dragging={drop.active || undefined}
        className={cn(
          "relative flex w-full items-end gap-1.5 rounded-[26px] border border-border-strong bg-surface-1 py-1.5 pr-1.5 transition-colors",
          leading ? "pl-2.5" : "pl-4",
          "focus-within:border-text-tertiary",
          drop.active && "border-primary ring-2 ring-primary/40"
        )}
      >
        {drop.active && (
          // Tipis di atas card: input tetap terlihat samar di bawahnya.
          // pointer-events-none → tak pernah jadi target dragenter/leave sendiri.
          <div
            aria-hidden
            data-pixel="frame"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[26px] bg-surface-1/90 text-sm font-medium text-accent-ink"
          >
            <ImagePlus className="size-4" />
            Lepaskan untuk melampirkan
          </div>
        )}
        {leading && (
          // 28px inside the 40px input row: centred on the first line, so the
          // composer height is unchanged (delta 0px).
          <span aria-hidden="true" className="mb-1.5 flex size-7 shrink-0 items-center justify-center self-end">
            {leading}
          </span>
        )}
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => {
            // Clicking elsewhere closes the palette; tapping an item can't
            // trigger this — the menu container preventDefaults its pointerdown.
            if (paletteOpen) setSlashDismissed(parsedSlash.query);
          }}
          onKeyDown={(event) => {
            if (paletteOpen && touchPrimary === false && !event.nativeEvent.isComposing) {
              if (event.key === "ArrowDown" && slashMatches.length > 0) {
                event.preventDefault();
                setSlashActiveIndex((safeSlashIndex + 1) % slashMatches.length);
                return;
              }
              if (event.key === "ArrowUp" && slashMatches.length > 0) {
                event.preventDefault();
                setSlashActiveIndex((safeSlashIndex - 1 + slashMatches.length) % slashMatches.length);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlashDismissed(parsedSlash.query);
                return;
              }
              // Enter picks the highlighted command INSTEAD of sending — no
              // slash text ever reaches the gateway as a chat message. With no
              // match the palette stays out of the way (existing send falls
              // through, same as before the palette existed).
              if (event.key === "Enter" && slashMatches.length > 0) {
                event.preventDefault();
                selectSlashCommand(slashMatches[safeSlashIndex]);
                return;
              }
            }
            if (slashHelpOpen && event.key === "Escape") {
              event.preventDefault();
              setSlashHelpOpen(false);
              return;
            }
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            ) {
              return;
            }
            // Coarse (touch) primary input: Enter is a newline; sending is
            // button-only. Intercept only when the pointer is known-fine.
            if (touchPrimary !== false) return;
            event.preventDefault();
            submit();
          }}
          placeholder="Message Hermes…"
          aria-label="Message Hermes"
          className={cn(
            "max-h-[122px] min-w-0 flex-1 resize-none bg-transparent py-[9px] text-[15px] leading-[22px] text-text-primary outline-none placeholder:text-text-tertiary",
            voiceActive && "hidden"
          )}
        />

        {voiceActive && (
          <div
            role="status"
            aria-live="polite"
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 py-[9px] text-[15px] leading-[22px]"
          >
            {recorder.state === "transcribing" ? (
              <>
                <Loader2 aria-hidden className="size-4 shrink-0 text-text-secondary motion-safe:animate-spin" />
                <span className="truncate text-text-secondary tabular-nums">
                  {privacyMode ? (
                    <>
                      Mentranskripsi… {Math.floor(recorder.transcribeMs / 1000)}s
                    </>
                  ) : (
                    "Mentranskripsi…"
                  )}
                </span>
                {privacyMode && (
                  <span
                    data-pixel="square"
                    className="flex shrink-0 items-center gap-1 rounded-full bg-status-connected/10 px-2 py-0.5 text-[11px] font-medium text-status-connected"
                    title="Audio tidak keluar VPS"
                  >
                    <ShieldCheck aria-hidden className="size-3" />
                    audio tidak keluar VPS
                  </span>
                )}
              </>
            ) : (
              <>
                <span aria-hidden className="relative flex size-2.5 shrink-0">
                  <span className="absolute inline-flex size-full rounded-full bg-status-error opacity-60 motion-safe:animate-ping" />
                  <span className="relative inline-flex size-2.5 rounded-full bg-status-error" />
                </span>
                <span className="truncate text-text-primary tabular-nums">
                  {recorder.state === "starting" ? "Membuka mikrofon…" : `Merekam… ${formatClock(recorder.elapsedMs)}`}
                </span>
              </>
            )}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5 pb-[2px]">
          {voiceActive ? (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Batal"
                    disabled={recorder.state === "transcribing"}
                    onClick={recorder.cancel}
                    className="shrink-0"
                  >
                    <X className="text-text-secondary" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Batal</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Selesai merekam"
                    disabled={recorder.state !== "recording"}
                    onClick={recorder.stop}
                    className="shrink-0 bg-status-error/15 text-status-error hover:bg-status-error/25"
                  >
                    <Check />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Selesai — transkripsikan</TooltipContent>
              </Tooltip>
            </>
          ) : (
            <>
          {speech && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Suara balasan"
                  aria-pressed={speech.enabled}
                  disabled={speech.busy}
                  onClick={speech.onToggle}
                  className="hidden shrink-0 sm:inline-flex"
                >
                  {speech.enabled ? (
                    <Volume2 className="text-accent-ink" />
                  ) : (
                    <VolumeX className="text-text-secondary" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{speech.enabled ? "Suara balasan: aktif" : "Suara balasan: mati"}</TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Attach image"
                disabled={!onPickFiles}
                onClick={() => fileRef.current?.click()}
                className="shrink-0"
              >
                <Paperclip className="text-text-secondary" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Attach image
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Rekam pesan suara"
                disabled={!onVoiceNotice || handsFreeOn}
                onClick={() => void recorder.start()}
                className="shrink-0"
              >
                <Mic className="text-text-secondary" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Rekam pesan suara
            </TooltipContent>
          </Tooltip>
            </>
          )}
        </div>

        {/* Hairline divider between the attach/mic cluster and send. */}
        <span aria-hidden className="mb-[9px] h-6 w-px shrink-0 self-end bg-border" />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon"
              disabled={primaryDisabled}
              aria-label={primaryLabel}
              aria-pressed={handsFreeOn ? true : undefined}
              data-pixel="button"
              onClick={onPrimaryClick}
              onPointerDown={startHold}
              onPointerMove={moveHold}
              onPointerUp={endHold}
              onPointerLeave={endHold}
              onPointerCancel={endHold}
              onContextMenu={(event) => {
                // Android fires contextmenu mid-long-press — suppress it while
                // a steer hold is possible (any press with text while running).
                if (streaming) event.preventDefault();
              }}
              className={cn(
                "relative size-11 shrink-0 touch-none overflow-hidden rounded-full outline-none select-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                primaryMode === "send" &&
                  "bg-primary text-on-accent hover:bg-accent-hover disabled:bg-surface-3 disabled:text-text-tertiary disabled:opacity-100",
                primaryMode === "voice" && "bg-surface-3 text-text-primary hover:bg-surface-2",
                (primaryMode === "stop" || primaryMode === "stop-hf") &&
                  // Theme-only fill: a transparent outlined square would show
                  // gaps where the stepped corners cut its 1px border.
                  "border border-border-strong bg-transparent text-text-primary hover:bg-surface-2 in-data-[theme=pixel]:bg-surface-2 in-data-[theme=pixel]:hover:bg-surface-3"
              )}
            >
              {/* Icon layers crossfade so the morph reads as one control. */}
              <span aria-hidden className="relative block size-4">
                <span
                  className={cn(
                    "absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
                    primaryMode === "send" ? "scale-100 opacity-100" : "scale-50 opacity-0"
                  )}
                >
                  <ArrowUp className="size-4" />
                </span>
                <span
                  className={cn(
                    "absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
                    primaryMode === "voice" ? "scale-100 opacity-100" : "scale-50 opacity-0"
                  )}
                >
                  <AudioLines className="size-4" />
                </span>
                <span
                  className={cn(
                    "absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
                    primaryMode === "stop" || primaryMode === "stop-hf"
                      ? "scale-100 opacity-100"
                      : "scale-50 opacity-0"
                  )}
                >
                  <Square className="size-3 fill-current" />
                </span>
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{primaryTooltip}</TooltipContent>
        </Tooltip>
      </form>
      </div>

      {steerEligible && (
        // Steer hint ONLY in the state that can actually steer: a running turn
        // plus typed text (button may read Kirim or Berhenti — long-press
        // steers on both). Touch gesture — desktop gets the hover tooltip.
        <div className="hidden items-center gap-1.5 pl-1 text-xs text-text-tertiary pointer-coarse:flex">
          <Hand className="size-3 shrink-0" aria-hidden />
          Tekan lama untuk steer
        </div>
      )}

      {/* Keyboard hint — fine-pointer devices only; on touch the send button
          is the obvious path and Enter must stay a newline. */}
      {touchPrimary === false && (
        <p className="hidden pl-1 text-[11px] text-text-tertiary sm:block">
          Enter kirim · Shift+Enter baris baru
        </p>
      )}
    </div>
  );
}

const CHIP_DOT: Record<HandsFreePhase, string> = {
  off: "bg-text-tertiary",
  starting: "bg-text-tertiary",
  calibrating: "bg-text-tertiary",
  listening: "bg-status-connected",
  recording: "bg-status-error",
  transcribing: "bg-status-working",
  thinking: "bg-status-working",
  speaking: "bg-primary",
  paused: "bg-text-tertiary",
};

/** Hands-free state chip — tapping it exits (no confirm). */
function HandsFreeChip({ phase, onExit }: { phase: HandsFreePhase; onExit: () => void }) {
  const pulse = phase === "listening" || phase === "recording" || phase === "speaking";
  return (
    <button
      type="button"
      onClick={onExit}
      aria-label={`Hands-free: ${HANDS_FREE_LABEL[phase]} — ketuk untuk keluar`}
      data-pixel="square"
      className="flex h-9 items-center gap-2 self-start rounded-full border border-border-strong bg-surface-2 pr-2.5 pl-3 text-[13px] outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <span aria-hidden className="relative flex size-2.5 shrink-0">
        {pulse && (
          <span className={cn("absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping", CHIP_DOT[phase])} />
        )}
        <span className={cn("relative inline-flex size-2.5 rounded-full", CHIP_DOT[phase])} />
      </span>
      <span className="font-medium text-text-primary">Hands-free</span>
      <span aria-live="polite" className="text-text-secondary">
        {HANDS_FREE_LABEL[phase]}
      </span>
      <span aria-hidden className="ml-1 flex items-center gap-1 text-text-tertiary">
        <X className="size-3.5" />
        keluar
      </span>
    </button>
  );
}

/**
 * Desktop drag-and-drop onto the composer card. Feeds the SAME
 * `onPickFiles` path as the paperclip (upload, tray, limits).
 * Anti-flicker: an enter/leave depth counter, so crossing child elements
 * never toggles the highlight. Only OS file drags react (text/link drags
 * fall through to the textarea as usual). Touch never fires these events.
 */
function useFileDropZone({
  onPickFiles,
  onAttachNotice,
}: {
  onPickFiles?: (files: File[]) => void;
  onAttachNotice?: (message: string) => void;
}) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);
  const zone = useRef<Element | null>(null);
  const reset = useCallback(() => {
    depth.current = 0;
    setActive(false);
  }, []);
  const enabled = !!onPickFiles;

  // Safety net for a missed final dragleave (Esc, leaving the window, a drop
  // elsewhere): a drag hovering anywhere OUTSIDE the zone clears the state.
  // (Not window `dragleave` + relatedTarget: Chrome often reports it null on
  // child crossings, which would flicker.)
  useEffect(() => {
    if (!active) return;
    const onWindowOver = (event: DragEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || !zone.current?.contains(target)) reset();
    };
    window.addEventListener("dragover", onWindowOver);
    window.addEventListener("drop", reset);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("dragover", onWindowOver);
      window.removeEventListener("drop", reset);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, [active, reset]);

  // Disconnect mid-drag: drop the highlight with it.
  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  const handlers = {
    onDragEnter: (event: React.DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      event.preventDefault();
      if (!enabled) return;
      zone.current = event.currentTarget;
      depth.current += 1;
      setActive(true);
    },
    onDragOver: (event: React.DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      // Always cancel so the browser never navigates to the dropped file;
      // when disconnected the cursor shows "not allowed" (paperclip inert).
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? "copy" : "none";
      // Self-heal: still hovering the zone after a stray reset → back on.
      if (enabled && depth.current === 0) {
        zone.current = event.currentTarget;
        depth.current = 1;
        setActive(true);
      }
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    },
    onDrop: (event: React.DragEvent) => {
      if (!dragHasFiles(event.dataTransfer.types)) return;
      event.preventDefault();
      reset();
      if (!onPickFiles) return; // disconnected: silent, like the inert paperclip
      const { accepted, rejected } = splitAcceptedFiles(Array.from(event.dataTransfer.files));
      if (rejected.length > 0) {
        onAttachNotice?.(
          rejected.length === 1
            ? `Format tidak didukung: ${rejected[0].name}`
            : `Format tidak didukung: ${rejected.length} file diabaikan`
        );
      }
      if (accepted.length > 0) onPickFiles(accepted);
    },
  };

  return { active, handlers };
}
