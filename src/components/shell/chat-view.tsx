"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";

import type { Session } from "@/lib/mock";
import { messageToMarkdown } from "@/lib/chat-utils";
import type {
  DecoratedChatBlock,
  DecoratedChatMessage,
  DecoratedStreamScript,
} from "@/lib/shiki-server";
import { ActivityGroup } from "@/components/chat/activity-group";
import { ApprovalCard } from "@/components/chat/approval-card";
import { ChatTopBar } from "@/components/chat/chat-top-bar";
import { CodeBlock, StreamingCodeBlock } from "@/components/chat/code-block";
import { Composer } from "@/components/chat/composer";
import { QueuedChips } from "@/components/chat/queued-chips";
import { AssistantTurn, UserTurn } from "@/components/chat/turn";
import { MarkdownMessage } from "@/components/chat/markdown-message";
import { OfflineBanner } from "@/components/chat/offline-banner";
import { SecretCard } from "@/components/chat/secret-card";
import { SubagentCard } from "@/components/chat/subagent-card";
import { Toast } from "@/components/chat/toast";
import { ChatEmptyState } from "@/components/chat/chat-empty-state";
import { useStreamReply } from "@/components/chat/use-stream-reply";
import { ScrollArea } from "@/components/ui/scroll-area";

function userText(message: DecoratedChatMessage): string {
  const block = message.blocks.find((b) => b.type === "markdown");
  return block?.type === "markdown" ? block.text : "";
}

function MessageList({ thread }: { thread: DecoratedChatMessage[] }) {
  return (
    <>
      {thread.map((message) =>
        message.role === "user" ? (
          <UserTurn key={message.id} text={userText(message)} />
        ) : (
          <AssistantTurn key={message.id} getMarkdown={() => messageToMarkdown(message)}>
            {message.blocks.map((block) => (
              <BlockRenderer key={block.id} block={block} />
            ))}
          </AssistantTurn>
        )
      )}
    </>
  );
}

function BlockRenderer({ block }: { block: DecoratedChatBlock }) {
  switch (block.type) {
    case "markdown":
      return <MarkdownMessage text={block.text} />;
    case "code":
      return <CodeBlock code={block.code} />;
    case "activity":
      return <ActivityGroup activity={block.activity} />;
    case "subagent":
      return <SubagentCard subagent={block.subagent} />;
    case "approval":
      return <ApprovalCard approval={block.approval} />;
    case "secret":
      return <SecretCard secret={block.secret} />;
  }
}

export function ChatView({
  session,
  thread,
  queued: initialQueued,
  streamScript,
}: {
  session: Session;
  thread: DecoratedChatMessage[];
  queued: { id: string; text: string }[];
  streamScript?: DecoratedStreamScript;
}) {
  const [live, setLive] = useState<DecoratedChatMessage[]>([]);
  const [queued, setQueued] = useState(initialQueued);
  const [offline, setOffline] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((message: string) => setToast(message), []);

  const stream = useStreamReply(
    useCallback(() => {
      if (!streamScript) return;
      const id = `live-${Date.now()}`;
      setLive((prev) => [
        ...prev,
        {
          id,
          role: "assistant" as const,
          blocks: [
            { type: "markdown" as const, id: `${id}-p`, text: streamScript.preamble },
            { type: "code" as const, id: `${id}-c`, code: streamScript.code },
          ],
        },
      ]);
    }, [streamScript])
  );

  const sendUserMessage = useCallback((text: string) => {
    const id = `live-${Date.now()}`;
    setLive((prev) => [
      ...prev,
      {
        id,
        role: "user" as const,
        blocks: [{ type: "markdown" as const, id: `${id}-t`, text }],
      },
    ]);
  }, []);

  const handleSend = (text: string) => {
    if (!text.trim()) return;
    sendUserMessage(text.trim());
    if (streamScript && !stream.isStreaming && stream.phase !== "stopped") {
      const code = streamScript.code.lines
        .map((line) => line.tokens.map((t) => t.text).join(""))
        .join("\n");
      stream.start(code);
    } else if (!streamScript) {
      showToast("Mock mode — no agent attached yet");
    }
  };

  const handleQueue = (text: string) => {
    setQueued((prev) => [...prev, { id: `q-${Date.now()}`, text }]);
    showToast("Queued — offline");
  };

  const handleSteer = (text: string) => {
    stream.stop();
    if (text) sendUserMessage(text);
    showToast("Steered");
  };

  const handleStop = () => {
    stream.stop();
    showToast("Stopped");
  };

  // Auto-scroll the timeline as messages land / tokens stream in.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end", behavior: "instant" });
  }, [live.length, stream.text, stream.phase]);

  const allMessages = [...thread, ...live];
  const showPartial = stream.phase !== "idle" && streamScript;

  return (
    <div className="latar-chat flex min-h-0 min-w-0 flex-1 flex-col">
      <ChatTopBar
        onNotice={showToast}
        title={session.title}
        meta={`${allMessages.length + (stream.phase !== "idle" ? 1 : 0)} messages · last active ${
          session.time === "now" ? "just now" : session.time === "yesterday" ? "yesterday" : `${session.time} ago`
        }`}
        dotClass={
          session.status === "approval"
            ? "bg-status-approval"
            : session.status === "working"
              ? "bg-status-working"
              : "bg-status-connected"
        }
        offline={offline}
        onToggleOffline={(next) => {
          setOffline(next);
          showToast(next ? "Offline — messages will queue" : "Reconnected");
        }}
        inspectorSessionId={session.id}
      />

      {/* Timeline — reading measure capped at 46rem, centered */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-4 py-6 lg:px-0 lg:py-8">
          {allMessages.length === 0 ? (
            <ChatEmptyState />
          ) : (
            <MessageList thread={allMessages} />
          )}

          {showPartial && (
            <AssistantTurn>
              <MarkdownMessage text={streamScript!.preamble} />
              <StreamingCodeBlock code={streamScript!.code} text={stream.text} />
              {stream.phase === "stopped" && (
                <div className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface-1 px-3 py-2 text-xs text-text-tertiary">
                  <Info className="size-3.5 shrink-0" aria-hidden />
                  Stream stopped — partial code kept.
                </div>
              )}
            </AssistantTurn>
          )}
          <div ref={bottomRef} aria-hidden className="h-px" />
        </div>
      </ScrollArea>

      {/* Composer stack — same reading measure, safe-area aware bottom padding */}
      <div className="shrink-0 px-4 pb-safe lg:px-6">
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-2.5 pt-1">
          {offline && (
            <OfflineBanner
              onRetry={() => {
                setOffline(false);
                showToast("Reconnected");
              }}
            />
          )}
          {queued.length > 0 && (
            <QueuedChips
              items={queued}
              onEdit={(id, text) =>
                setQueued((prev) =>
                  prev.map((q) => (q.id === id ? { ...q, text } : q))
                )
              }
              onRemove={(id) =>
                setQueued((prev) => prev.filter((q) => q.id !== id))
              }
              onSendNow={(id) => {
                const item = queued.find((q) => q.id === id);
                if (!item) return;
                setQueued((prev) => prev.filter((q) => q.id !== id));
                handleSend(item.text);
                showToast("Sent now");
              }}
            />
          )}
          <Composer
            streaming={stream.isStreaming}
            offline={offline}
            onSend={handleSend}
            onQueue={handleQueue}
            onStop={handleStop}
            onSteer={handleSteer}
          />
        </div>
      </div>

      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}
