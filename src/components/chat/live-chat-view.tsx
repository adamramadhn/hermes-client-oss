"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { periksaSesiSetelahPutus } from "@/lib/auth/sesi-akses";

import type { SlashCommandId } from "@/components/chat/slash-palette";
import type {
  GatewayEvent,
  LiveMessage,
  ApprovalRequestPayload,
  ClarifyRequestPayload,
  PromptSettledPayload,
  SessionInfoPayload,
  QueuedAdmission,
} from "@/lib/gateway/types";
import { postControl, sendProxyChat, uploadProxyAttachment, announceSessionsChanged, autoTitleProxySession, fetchProxyMessages } from "@/lib/gateway/client";
import { mapTranscript } from "@/lib/gateway/shared";
import { canResyncTranscript, LONG_HIDDEN_MS, mergeResyncedTranscript } from "@/lib/pwa/freshness";
import { markActivity } from "@/lib/pwa/resume";
import { useBusy, useOnResume } from "@/hooks/use-resume";
import { isDefaultSessionTitle } from "@/lib/session-title";
import { isInternalNoticeText } from "@/lib/gateway/internal-notice";
import {
  mergeParkedApprovals,
  parkedApprovals,
  parkedClarifies,
  replayedApprovals,
  visibleQueued,
} from "@/lib/gateway/prompts";
import { downloadMarkdown } from "@/lib/export-markdown";
import {
  editOffline,
  enqueueOffline,
  loadOfflineQueue,
  removeOffline,
  saveOfflineQueue,
  type OfflineItem,
} from "@/lib/offline-queue";
import { applyInspectorEvent, promoteUnsettledToRunning, seedInspector } from "@/lib/inspector/store";
import type { InspectorFeed } from "@/lib/inspector/types";
import { ChatTopBar } from "@/components/chat/chat-top-bar";
import { ApprovalCard } from "@/components/chat/approval-card";
import { AssistantTurn } from "@/components/chat/turn";
import { ClarifyCard } from "@/components/chat/clarify-card";
import { MascotCat } from "@/components/mascot/mascot-cat";
import { MascotGreeting } from "@/components/mascot/mascot-greeting";
import { useMascotState } from "@/components/mascot/use-mascot-state";
import { shouldShowGreeting, voiceMascotState } from "@/lib/mascot/presence";
import { Composer, type ComposerAttachment } from "@/components/chat/composer";
import { LiveMessageItem } from "@/components/chat/live-message";
import { MarkdownMessage } from "@/components/chat/markdown-message";
import { ModelPickerSheet } from "@/components/chat/model-picker-sheet";
import { OfflineBanner } from "@/components/chat/offline-banner";
import { StatusDialog } from "@/components/chat/status-dialog";
import { SteerPendingChip } from "@/components/chat/steer-pending-chip";
import { TurnActivityBlock } from "@/components/chat/turn-activity";
import { useHandsFree } from "@/components/chat/use-hands-free";
import { useReplySpeech } from "@/components/chat/use-reply-speech";
import { useSessionPrompts } from "@/components/chat/use-session-prompts";
import { useNewSession } from "@/hooks/use-new-session";
import { isPrivacyPaused, pausePrivacy, resumePrivacy, usePrivacySettings } from "@/lib/voice/privacy";
import { BARGE_IN_PREF_EVENT, getBargeInEnabled, setBargeInEnabled } from "@/lib/voice/barge-pref";
import {
  TURN_EVENT_TYPES,
  appendNote,
  applyTurnEvent,
  finishTurn,
  newTurn,
  type TurnActivity,
} from "@/lib/turn-activity/model";
import { QueuedChips } from "@/components/chat/queued-chips";
import { Toast } from "@/components/chat/toast";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollFollowPill } from "@/components/chat/scroll-follow-pill";
import { useScrollFollow } from "@/components/chat/use-scroll-follow";
import { cn } from "cn";

const NO_OFFLINE: OfflineItem[] = [];

export function LiveChatView({
  session,
  initialMessages,
  initialInspector,
  meta,
}: {
  session: { id: string; title: string };
  initialMessages: LiveMessage[];
  /** Inspector feed derived server-side from the same transcript tail. */
  initialInspector: InspectorFeed;
  /** Header meta line, e.g. "12 messages · last active 4m ago". */
  meta?: string;
}) {
  const [messages, setMessages] = useState<LiveMessage[]>(initialMessages);
  const [streamText, setStreamText] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [connected, setConnected] = useState(false);
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [queued, setQueued] = useState<QueuedAdmission[]>([]);
  // Mid-turn steer accepted, not yet consumed: the gateway injects it only at
  // the next step boundary. Local, render-only — never a transcript row.
  const [steerPending, setSteerPending] = useState(false);
  useEffect(() => {
    setSteerPending(false);
  }, [session.id]);
  const [generation, setGeneration] = useState<number | null>(null);
  const [attachments, setAttachments] = useState<
    (ComposerAttachment & { path?: string; mime?: string })[]
  >([]);
  const stoppedTurn = useRef(false);
  // Latency stages (console.debug, hands-free/streaming only, no text content).
  // Ref-mirrored so the SSE subscription never re-opens on phase changes.
  const firstDeltaAt = useRef(0);
  const voiceStageRef = useRef({ handsFree: false });
  // Auto-title single-flight: at most one attempt per session per mount, and
  // only for a first user message on a still-default title (the route
  // re-checks the authoritative gateway-side title anyway).
  const autoTitleDoneFor = useRef<string | null>(null);

  /* Live turn activity (reasoning + tool steps). Refs are the source of truth
     inside the SSE handler so no setState updater ever nests another. */
  const [liveTurn, setLiveTurn] = useState<TurnActivity | null>(null);
  /* Composer mascot inputs: last turn outcome (sukses/error) + last activity
     (for tidur). Purely visual — set beside the existing turn handling. */
  const [turnOutcome, setTurnOutcome] = useState<{ kind: "complete" | "error"; at: number } | null>(null);
  const [mascotActivityAt, setMascotActivityAt] = useState(() => Date.now());
  /** Composer has text: the empty-session greeting stops waving and sits. */
  const [composerTyping, setComposerTyping] = useState(false);
  const turnRef = useRef<TurnActivity | null>(null);
  const streamRef = useRef("");
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const streamingRef = useRef(streaming);
  useEffect(() => {
    streamingRef.current = streaming;
  }, [streaming]);
  // In-flight sends + last send time: a fresh optimistic bubble may not be
  // persisted yet, so a transcript resync must wait (see canResyncTranscript).
  const sendingRef = useRef(0);
  const lastSendAtRef = useRef(0);
  const commitTurn = useCallback((next: TurnActivity | null) => {
    turnRef.current = next;
    setLiveTurn(next);
  }, []);
  const setStream = useCallback((next: string) => {
    streamRef.current = next;
    setStreamText(next);
  }, []);

  const showToastLocal = useCallback((message: string) => setToast(message), []);

  /* ---------------- Slash command surfaces (non-persistent) ----------------
     /model and /status open floating surfaces fed by gateway reads;
     /new creates a session via the shared hook. NONE of these append to the
     gateway-backed transcript — the composer clears the command text before
     the parent reacts, so no fake local message and no chat send. */
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const newSession = useNewSession({ onToast: showToastLocal });
  const handleSlashCommand = useCallback(
    (id: SlashCommandId, arg?: string) => {
      switch (id) {
        case "model":
          setModelPickerOpen(true);
          break;
        case "status":
          setStatusOpen(true);
          break;
        case "new":
          void newSession.start(arg);
          break;
        default:
          break;
      }
    },
    [newSession]
  );

  const privacy = usePrivacySettings();

  const speech = useReplySpeech(showToastLocal);
  const {
    speaking,
    stop: stopSpeech,
    speak: speakReply,
    streamActive,
    feedStream,
    finishStream,
    stopStream,
    warm: warmSpeech,
    armFiller,
    cancelFiller,
    primeFiller,
    muted,
    resetMute,
    toggleMute,
  } = speech;
  const prompts = useSessionPrompts(session.id, setGeneration);
  const { approvals, clarifies, mergeApproval, mergeClarify, settle: settlePrompt, reconcile: reconcilePrompts, knownIds: knownPromptIds } = prompts;

  /* ---------------- queue controls ---------------- */
  const queueAction = async (
    action: "steer" | "cancel" | "replace",
    admissionId: string,
    text?: string
  ) => {
    const result = await postControl(action, {
      session_id: session.id,
      admission_id: admissionId,
      ...(text !== undefined ? { text } : {}),
    });
    if (!result.ok) {
      showToastLocal(
        result.reason === "timeout" ? "Gateway slow — try again" : `Couldn't ${action} — ${result.reason}`
      );
      return false;
    }
    setQueued((prev) => prev.filter((q) => q.admission_id !== admissionId));
    if (action === "steer" && (streaming || turnRef.current)) setSteerPending(true);
    showToastLocal(
      action === "steer" ? "Steer terkirim" : action === "cancel" ? "Removed" : "Queued edit saved"
    );
    return true;
  };

  /* ---------------- Inspector feed (history seed) ---------------- */
  // Inspector feed seed: history-derived rows are loaded ONCE per session.
  // Re-seeding on every parent re-render (router.refresh) would wipe the live
  // event-derived rows the SSE stream accumulated since load.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (seededFor.current === session.id) return;
    seededFor.current = session.id;
    seedInspector(session.id, initialInspector);
  }, [session.id, initialInspector]);

  /* ---------------- Transcript resync (resume / reconnect) ----------------
     The SSE stream only carries events from the moment it attaches. Anything
     that happened while the PWA sat frozen in recents (or while the stream
     was down) never reaches this view — the transcript was frozen at the
     server render. Re-pull the tail when idle and fold it in. */
  const resyncAbort = useRef<AbortController | null>(null);
  const resyncTranscript = useCallback(async () => {
    const gate = () =>
      canResyncTranscript({
        streaming: streamingRef.current,
        hasLiveTurn: !!turnRef.current,
        sending: sendingRef.current > 0,
        now: Date.now(),
        lastSendAt: lastSendAtRef.current,
      });
    if (!gate()) return;
    resyncAbort.current?.abort();
    const controller = new AbortController();
    resyncAbort.current = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    const result = await fetchProxyMessages(session.id, controller.signal);
    clearTimeout(timer);
    if (resyncAbort.current !== controller || controller.signal.aborted) return;
    resyncAbort.current = null;
    // Failure keeps what is on screen; a turn may also have started meanwhile.
    if (!result.ok || !gate()) return;
    const next = mergeResyncedTranscript(messagesRef.current, mapTranscript(result.data));
    if (next) setMessages(next);
  }, [session.id]);
  useEffect(
    () => () => {
      resyncAbort.current?.abort();
      resyncAbort.current = null;
    },
    [session.id]
  );

  useOnResume((info) => {
    // Long background stretch / network came back: the EventSource may be a
    // silent zombie (no error, no frames) — reopen it.
    if (info.kind === "online" || info.hiddenMs >= LONG_HIDDEN_MS) {
      setStreamEpoch((epoch) => epoch + 1);
    }
    void resyncTranscript();
  });

  // Stream (re)attached → events may have been missed while it was down.
  const wasConnectedRef = useRef(false);
  useEffect(() => {
    if (connected && !wasConnectedRef.current) void resyncTranscript();
    wasConnectedRef.current = connected;
  }, [connected, resyncTranscript]);

  /* ---------------- SSE stream ---------------- */
  useEffect(() => {
    const source = new EventSource(`/api/gw/stream?session=${encodeURIComponent(session.id)}`);

    source.addEventListener("state", (raw) => {
      try {
        const data = JSON.parse((raw as MessageEvent<string>).data) as { connected: boolean };
        setConnected(data.connected);
      } catch {
        // Malformed frame — ignore.
      }
    });

    source.addEventListener("gw-event", (raw) => {
      let event: GatewayEvent;
      try {
        event = (JSON.parse((raw as MessageEvent<string>).data) as { event: GatewayEvent }).event;
      } catch {
        return;
      }
      if (event.session_id && event.session_id !== session.id) return;

      // tool.* / subagent.* / message.complete → Inspector feed.
      applyInspectorEvent(session.id, event);

      // Reasoning / tool / subagent frames → the running turn's activity block.
      if (TURN_EVENT_TYPES.has(event.type) && !stoppedTurn.current) {
        // A live turn proves the session is mid-flight: history rows left
        // without a result (in-flight calls at page load) become "running".
        promoteUnsettledToRunning(session.id);
        const now = Date.now();
        let turn = turnRef.current;
        if (!turn) {
          // Out-of-turn frames (a background subagent outliving its turn) carry
          // no execution stamp: they belong to no live turn.
          if (typeof event.execution_generation !== "number") return;
          // Attached mid-turn: continue the transcript's unfinished tail block.
          const last = messagesRef.current[messagesRef.current.length - 1];
          if (last?.role === "assistant" && last.activity?.partial && !last.text) {
            turn = { ...last.activity, running: true, partial: false, approx: false };
            setMessages((prev) => prev.filter((message) => message.id !== last.id));
          } else {
            turn = newTurn(`live-turn-${now}`, now);
          }
          setStreaming(true);
        }
        // Text streamed before a tool call is interim commentary, not the reply.
        if ((event.type === "tool.start" || event.type === "tool.generating") && streamRef.current.trim()) {
          turn = appendNote(turn, streamRef.current, now);
          setStream("");
          // Commentary is not spoken through to the reply: cut the stream
          // session (deliberate, no fallback); post-tool deltas open a new one.
          stopStream();
        }
        const next = applyTurnEvent(turn, event, now);
        if (next !== turnRef.current) commitTurn(next);
        return;
      }

      switch (event.type) {
        case "message.start": {
          stoppedTurn.current = false;
          // Mascot: a new turn clears the previous outcome (error/sukses).
          setTurnOutcome(null);
          setMascotActivityAt(Date.now());
          // New progress = a pending steer has been consumed.
          setSteerPending(false);
          setStream("");
          setStreaming(true);
          commitTurn(newTurn(`live-turn-${Date.now()}`, Date.now()));
          // Fresh turn: any still-open streamed reply is cut (its deltas belong
          // to the previous message).
          stopStream();
          firstDeltaAt.current = 0;
          break;
        }
        case "message.delta": {
          if (stoppedTurn.current) break;
          const payload = event.payload as { text?: string | null } | undefined;
          if (payload?.text) {
            setStream(streamRef.current + payload.text);
            // Speech overlaps generation: deltas flow into the speak-stream
            // socket while the reply is still being produced.
            feedStream(payload.text);
            if (
              firstDeltaAt.current === 0 &&
              (voiceStageRef.current.handsFree || streamActive())
            ) {
              firstDeltaAt.current = Date.now();
              console.debug("[voice-timing] first_delta", firstDeltaAt.current);
            }
          }
          break;
        }
        case "message.interim": {
          if (stoppedTurn.current) break;
          const payload = event.payload as { text?: string } | undefined;
          if (payload?.text) {
            setStream((streamRef.current ? `${streamRef.current}\n\n` : "") + payload.text);
          }
          break;
        }
        case "message.complete": {
          const payload = (event.payload ?? {}) as {
            text?: unknown;
            status?: "complete" | "error" | "interrupted" | null;
            error?: string | null;
            failure_reason?: string | null;
            reasoning?: unknown;
            usage?: unknown;
          };
          const now = Date.now();
          const reasoning = typeof payload.reasoning === "string" ? payload.reasoning : undefined;
          const open = turnRef.current ?? (reasoning ? newTurn(`live-turn-${now}`, undefined, false) : null);
          const finished = open
            ? finishTurn(open, { at: now, status: payload.status ?? "complete", reasoning })
            : null;
          const activity = finished && finished.entries.length > 0 ? finished : undefined;
          commitTurn(null);
          setSteerPending(false);
          const text =
            typeof payload.text === "string" && payload.text.trim()
              ? payload.text
              : activity
                ? ""
                : "*(turn ended without text)*";
          setMessages((prev) => [
            ...prev,
            {
              id: `live-${now}-${Math.random().toString(36).slice(2, 7)}`,
              role: "assistant",
              text,
              status: payload.status ?? "complete",
              ts: now,
              ...(activity ? { activity } : {}),
            },
          ]);
          setStreaming(false);
          setStream("");
          // Mascot: sukses plays one loop, error holds until the next send/turn.
          setTurnOutcome(
            payload.status === "error"
              ? { kind: "error", at: now }
              : payload.status === "interrupted"
                ? null
                : { kind: "complete", at: now }
          );
          setMascotActivityAt(now);
          if (payload.status !== "error" && typeof payload.text === "string" && payload.text.trim()) {
            // Streaming transport when voice rides gateway audio; batch path
            // otherwise (device voice / voice off is the old complete-only flow).
            if (!finishStream(payload.text)) speakReply(payload.text);
          }
          if (payload.status === "error") {
            showToastLocal(payload.error || payload.failure_reason || "Turn failed");
          }
          break;
        }
        // ---- real approvals / clarify ----
        case "approval.request": {
          const payload = event.payload as ApprovalRequestPayload | undefined;
          if (payload?.prompt_id) mergeApproval(payload);
          break;
        }
        case "approval.settled": {
          const payload = event.payload as PromptSettledPayload | undefined;
          if (payload?.prompt_id) settlePrompt(payload.prompt_id, "approval");
          break;
        }
        case "clarify.request": {
          const payload = event.payload as ClarifyRequestPayload | undefined;
          if (payload?.prompt_id) mergeClarify(payload);
          break;
        }
        case "clarify.settled": {
          const payload = event.payload as PromptSettledPayload | undefined;
          if (payload?.prompt_id) settlePrompt(payload.prompt_id, "clarify");
          break;
        }
        // ---- queue (session.info publishes the pending admissions) ----
        case "session.info": {
          const payload = event.payload as SessionInfoPayload | undefined;
          if (typeof payload?.execution_generation === "number") {
            setGeneration(payload.execution_generation);
          }
          if (Array.isArray(payload?.pending)) {
            setQueued(visibleQueued(payload.pending));
          }
          if (payload?.running === true) stoppedTurn.current = false;
          break;
        }
        // ---- session.usage: no-op (meter context dihapus) ----
        case "session.usage": {
          /* session.usage: tidak dipakai lagi — meter context dihapus. */
          break;
        }
        default:
          break;
      }
    });

    // Browser ↔ app server dropped (server restart, network): no live evidence
    // remains. EventSource retries on its own; the server sends a fresh
    // `state` frame once the stream reopens.
    source.onerror = () => {
      setConnected(false);
      // EventSource hides the HTTP status: an expired Access session must show
      // the "sesi login habis" overlay, not a silent "unreachable" state.
      periksaSesiSetelahPutus();
    };

    return () => source.close();
  }, [session.id, streamEpoch, showToastLocal, mergeApproval, mergeClarify, settlePrompt, commitTurn, setStream, speakReply, stopStream, feedStream, finishStream, streamActive]);

  // Replay every prompt still parked on the gateway when we attach / reconnect
  // (an approval raised while the app was closed: push → open → card here).
  // The resume snapshot is the source of truth — it carries prompt_id AND
  // execution_generation for approvals and clarifies alike. `approval.pending`
  // only lists { request_id, command, … } (no generation), so it is a fallback
  // when the snapshot read fails; each approval is acked by its request id.
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    void (async () => {
      const before = knownPromptIds();
      const [snapshot, replay] = await Promise.all([
        postControl("prompts", { session_id: session.id }),
        postControl("replay", { session_id: session.id }),
      ]);
      if (!alive) return;
      const snap = snapshot.ok
        ? (snapshot.data as { prompts?: unknown; execution_generation?: unknown } | null)
        : null;
      const generation = typeof snap?.execution_generation === "number" ? snap.execution_generation : null;
      const approvalsParked = mergeParkedApprovals(
        parkedApprovals(snap?.prompts),
        replay.ok ? replayedApprovals(replay.data, generation) : []
      );
      const clarifiesParked = parkedClarifies(snap?.prompts);
      for (const prompt of approvalsParked) {
        mergeApproval(prompt);
        // Tell the gateway the card is on screen (approval.received receipt).
        void postControl("ack", { session_id: session.id, request_id: prompt.prompt_id });
      }
      for (const prompt of clarifiesParked) mergeClarify(prompt);
      // Settled while we were not listening (timeout / another client):
      // close stale cards — only on a successful snapshot read.
      if (snapshot.ok) {
        reconcilePrompts(
          new Set(approvalsParked.map((p) => p.prompt_id)),
          new Set(clarifiesParked.map((p) => p.prompt_id)),
          before
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [connected, session.id, mergeApproval, mergeClarify, reconcilePrompts, knownPromptIds]);

  /* Screen-reader announcements for turn lifecycle (not token-by-token). */
  const working = streaming || !!liveTurn;
  const pendingApprovals = approvals.filter((p) => !p.decision).length + clarifies.filter((p) => p.answered === null).length;
  const mascotState = useMascotState({
    working,
    toolRunning: !!liveTurn?.entries.some((entry) => entry.type === "tool" && entry.status === "running"),
    asking: pendingApprovals > 0,
    outcome: turnOutcome,
    lastActivityAt: mascotActivityAt,
  });
  const [announcement, setAnnouncement] = useState("");
  const wasWorking = useRef(false);
  useEffect(() => {
    if (pendingApprovals > 0) setAnnouncement("Hermes menunggu jawabanmu");
    else if (working && !wasWorking.current) setAnnouncement("Hermes sedang bekerja");
    else if (!working && wasWorking.current) setAnnouncement("Balasan Hermes selesai");
    wasWorking.current = working;
  }, [working, pendingApprovals]);

  // Auto-follow: pinned to the bottom only while the user is there. Scrolling
  // up detaches (nothing moves the timeline) and new structural updates —
  // never tokens — are counted into the "N pembaruan baru" pill.
  const follow = useScrollFollow({
    resetKey: session.id,
    pinKey: streamText,
    snapshot: {
      messages: messages.length,
      turn: streaming || liveTurn ? 1 : 0,
      steps: liveTurn?.entries.filter((entry) => entry.type === "tool" && entry.status !== "running").length ?? 0,
      approvals: approvals.length,
      clarifies: clarifies.length,
      queued: queued.length,
    },
  });

  const pickFiles = (files: File[]) => {
    const room = 10 - attachments.length;
    if (room <= 0) {
      showToastLocal("Up to 10 images per message");
      return;
    }
    for (const file of files.slice(0, room)) {
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const previewUrl = URL.createObjectURL(file);
      setAttachments((prev) => [...prev, { id, previewUrl, name: file.name, status: "uploading" }]);
      void uploadProxyAttachment(session.id, file).then((result) => {
        setAttachments((prev) =>
          prev.map((item) =>
            item.id !== id
              ? item
              : result.ok
                ? { ...item, status: "ready", path: result.data.path, mime: result.data.mime }
                : { ...item, status: "error" }
          )
        );
        if (!result.ok) showToastLocal(`Upload failed: ${result.reason}`);
      });
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const gone = prev.find((item) => item.id === id);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  /* ---------------- Offline queue (flushed on reconnect) ---------------- */
  // Owned by a session id so a session switch never saves one queue under another's key.
  const [offlineState, setOfflineState] = useState<{ sessionId: string | null; items: OfflineItem[] }>({
    sessionId: null,
    items: [],
  });
  const offlineQueue = offlineState.sessionId === session.id ? offlineState.items : NO_OFFLINE;
  const setOfflineQueue = useCallback(
    (change: (prev: OfflineItem[]) => OfflineItem[]) =>
      setOfflineState((prev) =>
        prev.sessionId === session.id ? { ...prev, items: change(prev.items) } : prev
      ),
    [session.id]
  );
  const flushing = useRef(false);
  useEffect(() => {
    setOfflineState({ sessionId: session.id, items: loadOfflineQueue(session.id) });
  }, [session.id]);
  useEffect(() => {
    if (offlineState.sessionId) saveOfflineQueue(offlineState.sessionId, offlineState.items);
  }, [offlineState]);

  const queueOffline = (text: string) => {
    if (!text.trim()) {
      showToastLocal("Gambar butuh koneksi — kirim ulang saat tersambung");
      return;
    }
    setOfflineQueue((prev) => enqueueOffline(prev, text));
    showToastLocal("Disimpan — dikirim otomatis saat tersambung");
  };

  const handleSend = async (
    text: string,
    options: { suppressQueuedToast?: boolean } = {}
  ): Promise<boolean> => {
    const trimmed = text.trim();
    const ready = attachments.filter((item) => item.status === "ready" && item.path && item.mime);
    if (!trimmed && ready.length === 0) return false;
    // Mascot: sending clears a held error and counts as activity.
    setTurnOutcome(null);
    setMascotActivityAt(Date.now());
    // BEFORE the optimistic append: has this session seen a user message yet?
    const isFirstUserMessage = !messagesRef.current.some((message) => message.role === "user");
    stopSpeech();
    // Failed uploads are dropped with the send; ready previews move into the bubble.
    for (const item of attachments) {
      if (!ready.includes(item)) URL.revokeObjectURL(item.previewUrl);
    }
    setAttachments([]);
    markActivity();
    lastSendAtRef.current = Date.now();
    sendingRef.current += 1;
    // Own send: back to the bottom and follow the reply.
    follow.jumpToBottom("instant");
    setMessages((prev) => [
      ...prev,
      {
        id: `live-user-${Date.now()}`,
        role: "user",
        text: trimmed,
        status: "complete",
        ts: Date.now(),
        ...(ready.length > 0 ? { images: ready.map((item) => item.previewUrl) } : {}),
      },
    ]);
    const result = await sendProxyChat(
      session.id,
      trimmed,
      ready.map((item) => ({ path: item.path as string, mime: item.mime as string }))
    ).finally(() => {
      sendingRef.current = Math.max(0, sendingRef.current - 1);
      lastSendAtRef.current = Date.now();
    });
    if (!result.ok) {
      showToastLocal(
        result.reason === "timeout"
          ? "Sent. Waiting for the gateway…"
          : `Not sent: ${result.reason}`
      );
      return false;
    }
    // First real message on a still-default "Sesi baru · …" title → auto-title
    // (silent; on success the rail + mobile list refresh via the event).
    if (
      isFirstUserMessage &&
      !isInternalNoticeText(trimmed) &&
      autoTitleDoneFor.current !== session.id &&
      isDefaultSessionTitle(session.title)
    ) {
      autoTitleDoneFor.current = session.id;
      void autoTitleProxySession(session.id, trimmed).then((autoTitle) => {
        if (autoTitle.ok && autoTitle.title) announceSessionsChanged();
      });
   }
    // prompt.submit on a running session is QUEUED by the gateway.
    if (result.data.status === "queued" && !options.suppressQueuedToast) {
      showToastLocal("Queued");
    }
    return true;
  };

  const interrupt = useCallback(async () => {
    stoppedTurn.current = true;
    setStreaming(false);
    setSteerPending(false);
    // Real interrupt: session.interrupt {session_id, execution_generation}.
    if (generation !== null) {
      const result = await postControl("interrupt", {
        session_id: session.id,
        execution_generation: generation,
      });
      if (!result.ok && result.reason !== "timeout") {
        showToastLocal(`Interrupt refused — ${result.reason}`);
      }
    }
    const now = Date.now();
    const turn = turnRef.current;
    const activity =
      turn && turn.entries.length > 0 ? finishTurn(turn, { at: now, status: "interrupted" }) : undefined;
    commitTurn(null);
    const text = streamRef.current;
    setStream("");
    if (text.trim() || activity) {
      setMessages((prev) => [
        ...prev,
        {
          id: `live-${now}-partial`,
          role: "assistant",
          text: text.trim() ? `${text}\n\n*(stopped)*` : "",
          status: "interrupted",
          ts: now,
          ...(activity ? { activity } : {}),
        },
      ]);
    }
  }, [generation, session.id, showToastLocal, commitTurn, setStream]);

  /* ---------------- Hands-free loop (Tahap 3-lite) ---------------- */
  /* Voice barge-in pref (toggle in the top-bar voice sheet, default OFF).
     The sheet and this view both re-read on the pref event, so the toggle
     stays in sync when either side (or the mic-lost handler below) writes
     it. */
  const [bargeInEnabled, setBargeInEnabledState] = useState(false);
  useEffect(() => {
    const sync = () => setBargeInEnabledState(getBargeInEnabled());
    sync();
    window.addEventListener(BARGE_IN_PREF_EVENT, sync);
    return () => window.removeEventListener(BARGE_IN_PREF_EVENT, sync);
  }, []);

  /* Explicit barge-in: the user cuts the voice (chat-area tap / stop button /
     hands-free toggle while it speaks). When a turn is RUNNING at that
     moment it is interrupted too, via the existing control helper. Stops
     that precede a NEW message or turn (handleSend, record start,
     message.start / tool boundaries) deliberately do NOT go through here —
     the new message replaces the turn, nothing to interrupt. Without a
     running turn this is exactly the old stop. */
  const bargeIn = () => {
    stopSpeech();
    if (streaming || turnRef.current) void interrupt();
  };

  /* Voice barge-in classified as REAL speech: same pattern as bargeIn (stop
     playback + interrupt a RUNNING turn), then the utterance becomes a
     normal hands-free turn (auto-submit, filler armed, back to listening).
     interrupt() is awaited so the new prompt never queues behind the turn it
     just cut. */
  const bargeUtterance = useCallback(
    (text: string) => {
      stopSpeech();
      const hadTurn = streaming || !!turnRef.current;
      void (async () => {
        if (hadTurn) await interrupt();
        if (voiceStageRef.current.handsFree) armFiller();
        void sendRef.current(text);
      })();
    },
    [stopSpeech, streaming, interrupt, armFiller]
  );

  const sendRef = useRef(handleSend);
  useEffect(() => {
    sendRef.current = handleSend;
  });
  useEffect(() => {
    if (!connected || offlineQueue.length === 0 || flushing.current) return;
    flushing.current = true;
    const [next] = offlineQueue;
    setOfflineQueue((prev) => removeOffline(prev, next.id));
    void sendRef.current(next.text).finally(() => {
      flushing.current = false;
    });
  }, [connected, offlineQueue, setOfflineQueue]);

  const handsFree = useHandsFree({
    agentBusy: streaming || !!liveTurn,
    speaking,
    bargeIn: bargeInEnabled,
    onUtterance: useCallback(
      (text: string) => {
        // Hands-free submit: arm the once-per-turn filler (plays only if no
        // reply audio arrives within ~2.5 s; cancelled on first_audio).
        if (voiceStageRef.current.handsFree) armFiller();
        void sendRef.current(text);
      },
      [armFiller]
    ),
    onBargeUtterance: bargeUtterance,
    onBargeMicLost: useCallback(() => {
      // Mic permission lost while barge-in was ON: the toggle turns itself
      // off + one clear message (same self-disabling pattern as the
      // spoken-reply toggle on autoplay block). stop() stays quiet so this
      // message is the one the user sees.
      if (getBargeInEnabled()) {
        setBargeInEnabled(false);
        showToastLocal("Izin mikrofon hilang — hands-free berhenti, barge-in suara dimatikan");
      }
    }, [showToastLocal]),
    onNotice: showToastLocal,
  });
  useEffect(() => {
    voiceStageRef.current.handsFree = handsFree.active;
  }, [handsFree.active]);
  // A running turn or live voice blocks the auto-reload on a new build.
  useBusy("chat-turn", streaming || !!liveTurn || handsFree.active || speaking);

  const toggleHandsFree = () => {
    if (handsFree.active) {
      // While a reply is read aloud the toggle is the barge-in; otherwise it exits.
      if (speaking) bargeIn();
      else handsFree.stop("Mode hands-free mati");
      resumeIfPaused();
      return;
    }
    // SOFT-PAUSE: hands-free needs Groq (it auto-sends), so private STT
    // pauses for this session and resumes on exit — the stored preference
    // is untouched. No extra tap: hands-free starts right away.
    if (privacy.stored.mode && !privacy.paused) {
      pausePrivacy();
      showToastLocal("Mode privat dijeda selama hands-free");
    }
    handsFreeWasActive.current = true;
    // Inside this tap: unlock audio + turn spoken replies on, then open the mic.
    speech.ensureOn();
    warmSpeech(); // keep the gateway TTS engine lease warm for hands-free
    primeFiller(); // pre-synthesize the slow-turn filler PCM (fire-and-forget)
    void handsFree.start();
  };

  /* Marked the moment hands-free is engaged; ANY exit (toggle off / chip /
     auto-pause / error / barge-exit / unmount) lifts the soft-pause. A reload
     clears it too: the pause is in-memory, so private mode is simply back
     after a reload. */
  const handsFreeWasActive = useRef(false);
  const resumeIfPaused = useCallback(() => {
    if (!isPrivacyPaused()) return;
    resumePrivacy();
    showToastLocal("Mode privat aktif kembali");
  }, [showToastLocal]);
  useEffect(() => {
    if (handsFree.active) {
      handsFreeWasActive.current = true;
      return;
    }
    if (!handsFreeWasActive.current) return;
    handsFreeWasActive.current = false;
    cancelFiller(); // leaving hands-free cuts a still-playing filler
    resetMute(); // mute is a per-hands-free-session state, never persisted
    resumeIfPaused();
  }, [handsFree.active, resumeIfPaused, cancelFiller, resetMute]);

  return (
    <div className="latar-chat flex min-h-0 min-w-0 flex-1 flex-col">
      <ChatTopBar
        onNotice={showToastLocal}
        onExport={() => downloadMarkdown(session.title, messages)}
        title={session.title}
        meta={meta}
        dotClass={connected ? "bg-status-connected" : "bg-text-tertiary"}
        offline={!connected}
        onToggleOffline={() => {
          showToastLocal("Offline mode is only for mock sessions");
        }}
        inspectorSessionId={session.id}
        speech={{ enabled: speech.enabled, busy: speech.busy, onToggle: speech.toggle }}
        sheetFooter={
          <div className="flex items-center gap-2 px-4 py-3 text-[13px] text-text-secondary">
            <span
              aria-hidden
              className={cn("size-2 rounded-full", connected ? "bg-status-connected" : "bg-text-tertiary")}
            />
            {connected ? "Gateway connected" : "Gateway disconnected"}
          </div>
        }
      />

      {/* Timeline — reading measure capped at 46rem, centered */}
      {/* Barge-in-lite: in hands-free, any tap on the chat cuts the reply
          audio — and a still-RUNNING turn via bargeIn below. */}
      <div ref={follow.containerRef} className="relative flex min-h-0 flex-1 flex-col">
        <ScrollArea
          className="min-h-0 flex-1"
          onPointerDown={handsFree.active && speaking ? bargeIn : undefined}
        >
          <div
            ref={follow.contentRef}
            role="region"
            aria-label="Percakapan"
            aria-busy={working}
            className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-4 py-6 lg:px-0 lg:py-8"
          >
            {messages.map((message) => (
              // Off-screen rows skip layout/paint on long sessions (remembered size once seen).
              <div
                key={message.id}
                className={cn(
                  "w-full [contain-intrinsic-size:auto_120px] [content-visibility:auto]",
                  // A system notice reads as the lead-in of the agent turn it triggers.
                  message.role === "notice" && "-mb-2 [contain-intrinsic-size:auto_32px]"
                )}
              >
                <LiveMessageItem message={message} />
              </div>
            ))}

            {/* Only still-pending approvals + clarify prompts sit at the end of the
                timeline. Settled ones (answered/skipped/denied/timeout/settled by
                another client) vanish here — their permanent record is the turn's
                activity block (clarify recap / approval step). They stay in state
                so prompt_id dedup (parked-clarify replay, *.settled) keeps working. */}
            {approvals.filter((prompt) => !prompt.decision).map((prompt) => (
              <ApprovalCard
                key={prompt.prompt_id}
                approval={{
                  title: "Hermes wants to run a command",
                  command: prompt.command || "(command redacted)",
                  target: "",
                  destructive: false,
                  description: prompt.description,
                  choices: prompt.choices,
                }}
                busy={prompt.busy}
                error={prompt.error}
                onDecide={(choice) => void prompts.decideApproval(prompt, choice)}
              />
            ))}
            {clarifies.filter((prompt) => prompt.answered === null).map((prompt) => (
              <ClarifyCard
                key={prompt.prompt_id}
                question={prompt.question || "The agent needs your input."}
                choices={prompt.choices}
                multiSelect={prompt.multi_select}
                busy={prompt.busy}
                error={prompt.error}
                onAnswer={(answer) => void prompts.answerClarify(prompt, answer)}
              />
            ))}

            {(streaming || liveTurn) && (
              <AssistantTurn>
                {liveTurn && (
                  <TurnActivityBlock
                    activity={liveTurn}
                    liveClarify={clarifies.some((prompt) => prompt.answered === null)}
                  />
                )}
                {steerPending && <SteerPendingChip />}
                {(streamText || !liveTurn) && (
                  <>
                    <MarkdownMessage text={streamText} />
                    <span
                      aria-hidden
                      className="ml-0.5 inline-block h-[15px] w-[7px] rounded-[1px] bg-primary motion-safe:animate-pulse"
                    />
                  </>
                )}
              </AssistantTurn>
            )}
            <div aria-hidden className="h-px" />
          </div>
        </ScrollArea>
        <ScrollFollowPill
          visible={follow.pill.visible}
          count={follow.pill.count}
          onJump={() => follow.jumpToBottom("smooth")}
        />
        {/* Empty session: centered greeting over the (empty) timeline. Gone
            with the first optimistic bubble; yields to the hands-free companion. */}
        {shouldShowGreeting({
          messages: messages.length,
          streaming,
          liveTurn: !!liveTurn,
          prompts: approvals.length + clarifies.length,
          queued: queued.length + offlineQueue.length,
          handsFree: handsFree.active,
        }) && <MascotGreeting typing={composerTyping} />}
      </div>

      {/* Composer stack — safe-area aware bottom padding */}
      <div className="shrink-0 px-4 pb-safe lg:px-6">
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-2.5 pt-1">
          {!connected && (
            <OfflineBanner
              onRetry={() => {
                setStreamEpoch((epoch) => epoch + 1);
                showToastLocal("Reconnecting to gateway…");
              }}
            />
          )}
          {offlineQueue.length > 0 && (
            <QueuedChips
              variant="offline"
              items={offlineQueue.map((item) => ({ id: item.id, text: item.text }))}
              onEdit={(id, text) => setOfflineQueue((prev) => editOffline(prev, id, text))}
              onRemove={(id) => setOfflineQueue((prev) => removeOffline(prev, id))}
              onSendNow={() => showToastLocal("Masih offline — terkirim otomatis saat tersambung")}
            />
          )}
          {queued.length > 0 && (
            <QueuedChips
              variant="gateway"
              items={queued.map((row) => ({ id: row.admission_id, text: row.text ?? "" }))}
              onEdit={(id, text) => void queueAction("replace", id, text)}
              onRemove={(id) => void queueAction("cancel", id)}
              onSendNow={(id) => void queueAction("steer", id)}
            />
          )}
          <Composer
            // Hands-free: the cat moves up to the chip row as a 40px voice
            // companion (one cat on screen, never two).
            leading={handsFree.active ? undefined : <MascotCat state={mascotState} size={28} className="rounded-md" />}
            handsFreeAside={<MascotCat state={voiceMascotState(handsFree.phase, mascotState)} size={40} />}
            onDraftPresenceChange={setComposerTyping}
            draftKey={session.id}
            streaming={streaming}
            offline={!connected}
            attachments={attachments}
            onPickFiles={connected ? pickFiles : undefined}
            onRemoveAttachment={removeAttachment}
            onAttachNotice={showToastLocal}
            onSend={(text) => void handleSend(text)}
            onQueue={queueOffline}
            onStop={bargeIn}
            onVoiceNotice={showToastLocal}
            onRecordStart={stopSpeech}
            speaking={speaking}
            speech={{ enabled: speech.enabled, busy: speech.busy, onToggle: speech.toggle }}
            // Reply-audio mute, contextual: only while hands-free is live AND
            // reply speech is on (otherwise it would be a misleading no-op).
            // The primary stop/exit is untouched — mute never replaces it.
            mute={
              handsFree.active && speech.enabled
                ? {
                    muted,
                    onToggle: () => {
                      toggleMute();
                      showToastLocal(muted ? "Suara dibunyikan" : "Suara dibisukan");
                    },
                  }
                : undefined
            }
            handsFree={{
              phase: handsFree.phase,
              onToggle: toggleHandsFree,
              // Full exit = stop the mode AND any reply audio. Exiting while a
              // reply plays is an explicit voice cut → a running turn is
              // interrupted too (penuh style still streams while speaking).
              // Without playing audio nothing is cut: a running turn keeps
              // going as text. The privacy soft-pause resumes via the
              // handsFreeWasActive effect below.
              onExit: () => {
                if (speaking) bargeIn();
                else stopSpeech();
                handsFree.stop("Mode hands-free mati");
              },
            }}
            onSteer={(text) => {
              // Long-press on the primary while a turn runs = steer. With a
              // visible queued admission, the typed text REPLACES its payload;
              // otherwise the text goes out as a message the gateway queues
              // behind the running turn. Toast lands via queueAction / here.
              const first = queued[0];
              if (first && text) {
                void queueAction("steer", first.admission_id, text);
              } else if (text) {
                // Captured BEFORE the send: only a steer on a RUNNING turn
                // gets the pending chip (an idle send is just a message).
                const running = streaming || !!turnRef.current;
                void handleSend(text, { suppressQueuedToast: true }).then((sent) => {
                  if (!sent) return;
                  showToastLocal("Steer terkirim");
                  if (running) setSteerPending(true);
                });
              }
            }}
            slash={{ onCommand: handleSlashCommand }}
          />
        </div>
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <ModelPickerSheet
        open={modelPickerOpen}
        onOpenChange={setModelPickerOpen}
        onToast={showToastLocal}
      />
      <StatusDialog open={statusOpen} onOpenChange={setStatusOpen} />
      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}
