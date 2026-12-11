import Link from "next/link";
import type { Metadata } from "next";

import { getSession, queuedBySession, streamScripts, threads } from "@/lib/mock";
import { decorateMessages, decorateStream } from "@/lib/shiki-server";
import {
  fetchGatewayMessages,
  fetchGatewaySessions,
  gatewayConfig,
} from "@/lib/gateway/server";
import { mapTranscript, relativeTime } from "@/lib/gateway/shared";
import { deriveInspectorFromTranscript } from "@/lib/inspector/derive";
import { ChatView } from "@/components/shell/chat-view";
import { LiveChatView } from "@/components/chat/live-chat-view";

/** All /s/[id] renders are dynamic: mock pages run through the same server
 *  decorate path (shiki highlighter is cached module-side), and real gateway
 *  ids fetch their transcript on demand. */
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const mock = getSession(id);
  if (mock) return { title: mock.title };
  const rows = await fetchGatewaySessions();
  const row = rows.ok
    ? rows.data.sessions.find((candidate) => candidate.id === id)
    : undefined;
  return { title: row?.title?.trim() || "Session" };
}

export default async function SessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // 1) Mock sessions keep the M2 static experience.
  const mock = getSession(id);
  if (mock) {
    const thread = await decorateMessages(threads[id] ?? []);
    const script = streamScripts[id];
    const stream = script ? await decorateStream(script) : undefined;
    return (
      <ChatView
        session={mock}
        thread={thread}
        queued={queuedBySession[id] ?? []}
        streamScript={stream}
      />
    );
  }

  // 2) Real gateway session: server-side transcript fetch (gateway is never
  //    reached from the browser directly).
  const transcript = await fetchGatewayMessages(id);
  if (!transcript.ok) {
    const { hasToken } = gatewayConfig();
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <span
          aria-hidden
          className="size-2 rounded-full bg-text-tertiary"
        />
        <p className="text-[15px] font-semibold text-text-primary">
          {hasToken
            ? "Gateway session unavailable"
            : "Gateway token not configured"}
        </p>
        <p className="max-w-sm text-[13px] text-text-tertiary">
          {hasToken
            ? "Could not load this session from the gateway right now. It may have been deleted, or the gateway is restarting."
            : "Set GATEWAY_TOKEN in .env.local (and restart the server) to load live sessions."}
        </p>
        <Link
          href="/"
          className="rounded-lg border border-border px-3 py-1.5 text-[13px] text-text-secondary hover:bg-surface-2"
        >
          Back to sessions
        </Link>
      </div>
    );
  }

  // Best-effort title from the session list.
  const rows = await fetchGatewaySessions();
  const row = rows.ok
    ? rows.data.sessions.find((candidate) => candidate.id === id)
    : undefined;

  return (
    <LiveChatView
      session={{ id, title: row?.title?.trim() || "Untitled session" }}
      meta={rowMeta(row?.message_count, row?.last_active)}
      initialMessages={mapTranscript(transcript.data)}
      initialInspector={deriveInspectorFromTranscript(transcript.data)}
    />
  );
}

function rowMeta(messageCount?: number, lastActive?: number): string | undefined {
  if (messageCount === undefined && lastActive === undefined) return undefined;
  const count = `${messageCount ?? 0} messages`;
  const active = lastActive
    ? `last active ${relativeTime(lastActive)}${relativeTime(lastActive) === "now" ? "" : " ago"}`
    : "last active unknown";
  return `${count} · ${active}`;
}
