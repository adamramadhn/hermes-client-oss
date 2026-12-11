"use client";

import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { CopyToast } from "@/components/chat/copy-toast";
import { SecretContentCard, SecretInlineChip } from "@/components/chat/secret-content-card";
import { SimpleCodeBlock } from "@/components/chat/simple-code-block";
import { decodeSecretCodeSpan, segmentSecrets, toRenderPieces } from "@/lib/secret-markers";
import { cleanCopyText, copyPlain, nodeToPlainText, notifyCopied, tapCopyBlocked } from "@/lib/tap-copy";

/** Body measure/leading for assistant prose (audit: 15.5px / 1.6). */
const PROSE = "text-[15.5px] leading-[1.6] text-text-primary/90";

/**
 * Assistant prose renderer — react-markdown + remark-gfm with renderers
 * matched to the Hermes palette. Body prose sits at ~90% opacity
 * (design: #F4F4F5E6).
 *
 * Info sensitif (assistant only): fenced ```secret blocks render as
 * SecretContentCard, inline %%..%% as SecretInlineChip — never as plaintext
 * or a plain code block. Streaming-safe: the same pure segmenter runs on
 * partial text, so content after an opening marker is masked immediately
 * ("menerima…") and never flashes as plaintext. Messages without markers
 * take the legacy path and render byte-identically to before.
 */
export function MarkdownMessage({ text }: { text: string }) {
  const pieces = useMemo(() => toRenderPieces(text), [text]);
  return (
    <div className={`flex w-full flex-col gap-3 ${PROSE}`}>
      {pieces.map((piece, index) =>
        piece.kind === "markdown" ? (
          <MarkdownDoc key={index} text={piece.text} />
        ) : (
          <SecretContentCard key={index} value={piece.value} complete={piece.complete} />
        )
      )}
      <CopyToast />
      <style>{`
        /* Bold run-in labels: separate from the previous block, stay 14px
           semibold secondary (set on strong); the paragraph itself gets a
           10px top margin via [data-label-lead]. */
        p[data-label-lead] { margin-top: 10px; }
      `}</style>
    </div>
  );
}

function codeChildrenToString(children: unknown): string {
  return Array.isArray(children)
    ? children.map((child) => (typeof child === "string" ? child : "")).join("")
    : typeof children === "string"
      ? children
      : "";
}

/**
 * Tap on a colored fragment (inline code pill) copies ONLY that fragment —
 * it wins over the enclosing li/td tap-copy: stopPropagation keeps the
 * parent handler from running, and `data-no-tap-copy` on the pill makes
 * tapCopyBlocked() bail out as a second guard. A live text selection
 * (long-press) still wins over both, like the unit-level tap-copy.
 */
export function handleFragmentTapCopy(event: React.MouseEvent<HTMLElement>, text: string) {
  event.stopPropagation();
  if (typeof window !== "undefined" && (window.getSelection()?.toString().length ?? 0) > 0) return;
  event.preventDefault();
  if (!text) return;
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!clipboard?.writeText) return;
  clipboard.writeText(text).then(
    () => notifyCopied("Tersalin: kode"),
    () => undefined
  );
}

/** Tap-to-copy handler for list items / table cells (links & selection bypass). */
function handleTapCopy(event: React.MouseEvent<HTMLElement>, text: string) {
  if (tapCopyBlocked(event.target)) return;
  const target = event.target as Element | null;
  // A deeper list item owns the click — copy only the tapped item's text.
  const nestedLi = target?.closest?.("li");
  if (nestedLi && event.currentTarget.contains(nestedLi) && nestedLi !== event.currentTarget) return;
  if (text) void copyPlain(text);
}

function MarkdownDoc({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        h1: (props) => (
          <h2 className="mt-2 text-[18px] leading-snug font-semibold text-text-primary" {...props} />
        ),
        h2: (props) => (
          <h2 className="mt-2 text-[17px] leading-snug font-semibold text-text-primary" {...props} />
        ),
        h3: (props) => (
          <h3 className="mt-1.5 text-[15px] leading-snug font-semibold text-text-primary" {...props} />
        ),
        p: (props) => {
          // A paragraph that OPENS with a bold run-in label ("**Note:** …")
          // gets extra top separation so labels scan as section markers.
          const first = Array.isArray(props.children) ? props.children[0] : props.children;
          const opensWithStrong =
            !!first && typeof first === "object" && "type" in first && (first as { type?: string }).type === "strong";
          return <p className={PROSE} {...props} data-label-lead={opensWithStrong || undefined} />;
        },
        strong: (props) => (
          <strong
            className="font-semibold text-text-primary"
            {...props}
          />
        ),
        em: (props) => <em className="italic" {...props} />,
        a: (props) => (
          <a
            className="font-medium text-accent-link underline underline-offset-2 hover:text-accent-ink"
            target="_blank"
            rel="noreferrer"
            {...props}
          />
        ),
        ul: (props) => (
          <ul
            className="list-disc space-y-[6px] pl-[1.5em] marker:text-text-tertiary"
            {...props}
          />
        ),
        ol: (props) => (
          <ol
            className="list-decimal space-y-[6px] pl-[1.5em] marker:text-text-tertiary"
            {...props}
          />
        ),
        li: (props) => {
          // Tap row = copy item text as plain text (markdown already parsed
          // away by the renderer). Prose paragraphs/headings stay tap-free.
          const itemText = cleanCopyText(nodeToPlainText(props.children));
          return (
            <li
              className={`${PROSE} cursor-pointer`}
              title="Ketuk untuk salin"
              {...props}
              onClick={(event) => handleTapCopy(event, itemText)}
            />
          );
        },
        blockquote: (props) => (
          <blockquote
            className="border-l-2 border-accent-muted pl-3 text-text-secondary italic"
            {...props}
          />
        ),
        code: ({ className, children, ...props }) => {
          // Inline secret placeholder (encoded by secret-markers): render the
          // masked chip — raw value never reaches the DOM.
          if (!className?.includes("language-")) {
            const secret = decodeSecretCodeSpan(codeChildrenToString(children));
            if (secret) {
              return <SecretInlineChip value={secret.value} complete={secret.complete} />;
            }
            // Inline code pill: fixed pill metrics that never change the
            // containing line's leading (baseline-aligned, padding inside the
            // 1.6 line box).
            const fragment = codeChildrenToString(children);
            return (
              <code
                className="cursor-pointer rounded-[6px] border border-border bg-code-inline-bg px-[6px] py-[2px] align-baseline font-mono text-[13px] leading-[inherit] text-code-fn"
                title="Ketuk untuk salin kode"
                {...props}
                data-no-tap-copy=""
                onClick={(event) => handleFragmentTapCopy(event, fragment)}
              >
                {children}
              </code>
            );
          }
          // Fenced code (inside `pre`) renders plain; fences only appear
          // if future mock content includes them.
          return (
            <code
              className="font-mono text-[13px] leading-[inherit] text-code-default"
              {...props}
            >
              {children}
            </code>
          );
        },
        pre: ({ children }) => {
          // Fenced code in live markdown: language is on the child <code>.
          const child = Array.isArray(children) ? children[0] : children;
          let lang: string | undefined;
          let code = "";
          if (child && typeof child === "object" && "props" in child) {
            const props = (child as { props?: { className?: string; children?: unknown } }).props;
            lang = /language-([\w+-]+)/.exec(props?.className ?? "")?.[1];
            const raw = props?.children;
            code = typeof raw === "string" ? raw : String(raw ?? "").replace(/\n$/, "");
          }
          // Safety net: a `secret` fence that slipped through as an indented
          // code block (4+ space indent) must still render masked, not leak.
          const leaked = code
            ? segmentSecrets(code).find((seg) => seg.kind === "secret" && !seg.inline)
            : undefined;
          if (leaked && leaked.kind === "secret") {
            return <SecretContentCard value={leaked.value} complete={leaked.complete} />;
          }
          return <SimpleCodeBlock code={code} lang={lang} />;
        },
        table: (props) => (
          <div className="w-full overflow-x-auto">
            <table
              className="w-full border-collapse overflow-hidden rounded-[10px] border border-border text-[13px]"
              {...props}
            />
          </div>
        ),
        th: (props) => (
          <th
            className="border-b border-border bg-surface-2 px-3 py-2 text-left font-semibold whitespace-nowrap text-text-secondary"
            {...props}
          />
        ),
        td: (props) => {
          // Tap cell = copy cell content as plain text.
          const cellText = cleanCopyText(nodeToPlainText(props.children));
          return (
            <td
              className="cursor-pointer border-b border-border px-3 py-2 align-top text-text-primary/90"
              title="Ketuk untuk salin"
              {...props}
              onClick={(event) => handleTapCopy(event, cellText)}
            />
          );
        },
        hr: () => <hr className="border-border" />,
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
