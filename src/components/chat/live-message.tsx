import type { LiveMessage } from "@/lib/gateway/types";
import { formatStamp } from "@/lib/chat/format-stamp";
import { AssistantTurn, UserTurn } from "@/components/chat/turn";
import { MarkdownMessage } from "@/components/chat/markdown-message";
import { TurnActivityBlock } from "@/components/chat/turn-activity";
import { SystemNoticeCard } from "@/components/chat/system-notice-card";

/** One persisted / finished timeline row. */
export function LiveMessageItem({ message }: { message: LiveMessage }) {
  if (message.role === "user") {
    return <UserTurn text={message.text} images={message.images} ts={message.ts} />;
  }
  if (message.role === "notice" && message.notice) {
    return (
      <SystemNoticeCard notice={message.notice} time={formatStamp(message.ts) || undefined} />
    );
  }
  if (message.role === "system" || message.role === "notice") {
    return <p className="w-full text-center text-xs text-text-tertiary italic">{message.text}</p>;
  }
  if (message.role === "tool") {
    return (
      <div className="flex h-9 w-full items-center gap-2.5 rounded-lg border border-border px-3">
        <span className="shrink-0 font-mono text-xs text-status-connected">✓</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-text-secondary">
          {message.toolName ? `${message.toolName} · ` : ""}
          {message.text}
        </span>
      </div>
    );
  }
  const activity = message.activity && message.activity.entries.length > 0 ? message.activity : undefined;
  return (
    <AssistantTurn
      ts={message.ts}
      error={message.status === "error"}
      getMarkdown={message.text ? () => message.text : undefined}
    >
      {activity && <TurnActivityBlock activity={activity} />}
      {(message.text || !activity) && <MarkdownMessage text={message.text || "*(empty reply)*"} />}
    </AssistantTurn>
  );
}
