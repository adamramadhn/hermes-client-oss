"use client";

import { useState, type ReactNode } from "react";

import { CopyMessageButton } from "@/components/chat/copy-message-button";
import { ImageLightbox } from "@/components/chat/image-lightbox";
import { handleFragmentTapCopy } from "@/components/chat/markdown-message";
import { SimpleCodeBlock } from "@/components/chat/simple-code-block";
import { formatStamp, stampIso } from "@/lib/chat/format-stamp";
import { parseUserMessage } from "@/lib/user-message-segments";
import type { UserMessageSegment } from "@/lib/user-message-segments";
import { cn } from "cn";

/**
 * One parsed piece of a user message → React node. Fenced code reuses the
 * shiki-free SimpleCodeBlock (same copy/wrap UX as assistant code); links get
 * the same accent/underline language as assistant markdown links, with
 * break-all so long URLs wrap inside the bubble instead of blowing it up.
 */
function renderUserSegment(segment: UserMessageSegment, key: number): ReactNode {
  switch (segment.kind) {
    case "code":
      return (
        <div key={key} className="w-full min-w-0">
          <SimpleCodeBlock code={segment.code} lang={segment.lang} />
        </div>
      );
    case "inline-code":
      return (
        <code
          key={key}
          className="cursor-pointer rounded-[6px] bg-surface-3 px-[6px] py-[2px] align-baseline font-mono text-[13px] text-code-fn"
          title="Ketuk untuk salin kode"
          data-no-tap-copy=""
          onClick={(event) => handleFragmentTapCopy(event, segment.code)}
        >
          {segment.code}
        </code>
      );
    case "link":
      return (
        <a
          key={key}
          href={segment.url}
          target="_blank"
          rel="noreferrer noopener"
          className="break-all font-medium text-accent-link underline underline-offset-2 hover:text-accent-ink"
        >
          {segment.text}
        </a>
      );
    case "text":
      return segment.text;
  }
}

/**
 * Small 12px tertiary bubble timestamp ("14:05" / "Kemarin 14:05" /
 * "27/11 14:05"). Renders nothing for a missing/invalid epoch.
 */
function Stamp({ ts, className }: { ts?: number; className?: string }) {
  const label = formatStamp(ts);
  if (!label) return null;
  const iso = stampIso(ts);
  return (
    <time
      dateTime={iso}
      title={ts ? new Date(ts).toLocaleString("id-ID") : undefined}
      className={cn("text-xs text-text-tertiary/80 tabular-nums", className)}
    >
      {label}
    </time>
  );
}

/** File name for the viewer header: the media `ref` basename, if any. */
function imageName(src: string): string | undefined {
  try {
    const url = new URL(src, "http://local");
    const ref = url.searchParams.get("ref") ?? url.pathname;
    const base = decodeURIComponent(ref).split(/[\\/]/).pop();
    return base || undefined;
  } catch {
    return undefined;
  }
}

/** Compact right-aligned user bubble (surface bg), timestamp right-aligned below. */
export function UserTurn({
  text,
  images = [],
  ts,
}: {
  text: string;
  images?: string[];
  /** Send time, epoch ms. Omit when unknown (mock data) — no stamp shown. */
  ts?: number;
}) {
  // Attached images open in the in-app lightbox (never a new browser tab).
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <div className="flex w-full flex-col items-end gap-1.5">
      {images.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {images.map((src, index) => (
            <button
              key={src}
              type="button"
              aria-label={`Lihat gambar ${index + 1} dari ${images.length}`}
              onClick={() => setViewing(index)}
              className="block cursor-zoom-in rounded-[12px]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- same-origin dynamic media */}
              <img
                src={src}
                alt="Gambar terlampir"
                loading="lazy"
                draggable={false}
                className="max-h-56 max-w-full rounded-[12px] border border-border bg-surface-2 object-cover"
              />
            </button>
          ))}
          <ImageLightbox
            images={images.map((src) => ({ src, name: imageName(src) }))}
            index={viewing}
            onIndexChange={setViewing}
          />
        </div>
      )}
      {text && (
        <div className="max-w-[85%] rounded-[16px] rounded-br-[4px] bg-surface-2 px-3.5 py-2.5 text-[15px] leading-[22px] text-pretty whitespace-pre-wrap text-text-primary">
          {parseUserMessage(text).map((segment, i) => renderUserSegment(segment, i))}
        </div>
      )}
      <Stamp ts={ts} className="-mt-0.5 px-1 leading-4" />
    </div>
  );
}

/**
 * Full-width assistant turn: small author row (label + bubble timestamp,
 * 12px tertiary) above the content, copy action in the row on hover.
 */
export function AssistantTurn({
  children,
  ts,
  error = false,
  getMarkdown,
}: {
  children: ReactNode;
  /** Reply time, epoch ms (same format as the user bubble). Omit when unknown. */
  ts?: number;
  error?: boolean;
  getMarkdown?: () => string;
}) {
  return (
    <div className="group/message flex w-full flex-col gap-2.5">
      <div className="flex h-5 w-full items-center gap-2">
        <span className="text-xs font-semibold text-text-tertiary">Hermes</span>
        <Stamp ts={ts} />
        <span aria-hidden className="h-px flex-1 bg-border/60" />
        {getMarkdown && (
          <CopyMessageButton getMarkdown={getMarkdown} />
        )}
      </div>
      <div
        className={cn(
          // 12px rhythm between blocks (prose, code, activity, cards).
          "flex w-full min-w-0 flex-col gap-3",
          error && "rounded-[10px] border border-status-error/40 bg-status-error/5 p-3"
        )}
      >
        {children}
      </div>
    </div>
  );
}
